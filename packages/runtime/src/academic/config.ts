import { replaceFile } from "@wordhub/store";
import { randomUUID } from "node:crypto";
import { lstat, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import {
  type AcademicScenario,
  DEFAULT_ACADEMIC_SCENARIO,
  DEFAULT_MANUSCRIPT_DIR,
  isAcademicScenario,
  validateManuscriptDir,
} from "@wordhub/academic";

export const ACADEMIC_CONFIG_RELATIVE_PATH = ".wordhub/academic.json";

export interface AcademicMount {
  id: string;
  label: string;
  path: string;
  readonly: true;
}

export interface AcademicConfig {
  schemaVersion: 1;
  scenario: AcademicScenario;
  manuscriptDir: string;
  mounts: AcademicMount[];
  templatePath?: string;
}

export interface AcademicConfigPatch {
  scenario?: AcademicScenario;
  manuscriptDir?: string;
  mounts?: AcademicMount[];
  templatePath?: string | null;
}

export function defaultAcademicConfig(): AcademicConfig {
  return {
    schemaVersion: 1,
    scenario: DEFAULT_ACADEMIC_SCENARIO,
    manuscriptDir: DEFAULT_MANUSCRIPT_DIR,
    mounts: [],
  };
}

async function assertNoSymlinks(
  folderPath: string,
  segments: readonly string[],
): Promise<void> {
  let current = path.resolve(folderPath);
  for (const segment of segments) {
    current = path.join(current, segment);
    const info = await lstat(current).catch((error: NodeJS.ErrnoException) => {
      if (error.code === "ENOENT") return undefined;
      throw error;
    });
    if (info?.isSymbolicLink())
      throw new Error(`学术配置文件路径含符号链接，已拒绝：${segment}`);
  }
}

function validateMounts(input: unknown): AcademicMount[] {
  if (!Array.isArray(input)) throw new Error("学术配置中的 mounts 必须是数组");
  const seenIds = new Set<string>();
  return input.map((item, index) => {
    if (!item || typeof item !== "object")
      throw new Error(`第 ${index + 1} 个挂载项无效`);
    const record = item as Record<string, unknown>;
    const id = typeof record.id === "string" ? record.id.trim() : "";
    const label = typeof record.label === "string" ? record.label.trim() : "";
    const mountPath = typeof record.path === "string" ? record.path.trim() : "";
    if (!id || id.length > 64 || !/^[a-zA-Z0-9_-]+$/u.test(id))
      throw new Error(`挂载标识无效：${String(record.id)}`);
    if (seenIds.has(id)) throw new Error(`挂载标识重复：${id}`);
    seenIds.add(id);
    if (!label || label.length > 80)
      throw new Error(`挂载名称无效：${String(record.label)}`);
    if (!mountPath || !path.isAbsolute(mountPath))
      throw new Error(`挂载路径必须是绝对路径：${String(record.path)}`);
    if (record.readonly !== undefined && record.readonly !== true)
      throw new Error("外部挂载目录只允许只读模式");
    return {
      id,
      label,
      path: path.resolve(mountPath),
      readonly: true as const,
    };
  });
}

function validateTemplatePath(input: unknown): string | undefined {
  if (input === undefined || input === null || input === "") return undefined;
  if (typeof input !== "string") throw new Error("模板路径必须是字符串");
  const trimmed = input.trim();
  if (!trimmed) return undefined;
  if (trimmed.includes("\0")) throw new Error("模板路径包含非法字符");
  return trimmed;
}

function normalizeConfig(raw: unknown): AcademicConfig {
  if (!raw || typeof raw !== "object") throw new Error("学术配置文件格式无效");
  const record = raw as Record<string, unknown>;
  const scenario =
    record.scenario === undefined
      ? DEFAULT_ACADEMIC_SCENARIO
      : isAcademicScenario(record.scenario)
        ? record.scenario
        : (() => {
            throw new Error(`不支持的学术写作场景：${String(record.scenario)}`);
          })();
  const manuscriptDir =
    record.manuscriptDir === undefined
      ? DEFAULT_MANUSCRIPT_DIR
      : typeof record.manuscriptDir === "string"
        ? validateManuscriptDir(record.manuscriptDir)
        : (() => {
            throw new Error("学术配置中的 manuscriptDir 必须是字符串");
          })();
  const mounts =
    record.mounts === undefined ? [] : validateMounts(record.mounts);
  const templatePath = validateTemplatePath(record.templatePath);
  return {
    schemaVersion: 1,
    scenario,
    manuscriptDir,
    mounts,
    ...(templatePath ? { templatePath } : {}),
  };
}

/** 读取项目级 `.wordhub/academic.json`；文件不存在时返回默认配置，拒绝符号链接。 */
export async function loadAcademicConfig(
  folderPath: string,
): Promise<AcademicConfig> {
  await assertNoSymlinks(folderPath, [".wordhub", "academic.json"]);
  const file = path.join(path.resolve(folderPath), ".wordhub", "academic.json");
  const text = await readFile(file, "utf8").catch(
    (error: NodeJS.ErrnoException) => {
      if (error.code === "ENOENT") return undefined;
      throw error;
    },
  );
  if (text === undefined) return defaultAcademicConfig();
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new Error("学术配置文件 academic.json 不是有效的 JSON");
  }
  return normalizeConfig(parsed);
}

/** 原子写入项目级 `.wordhub/academic.json`，保留未修改字段并拒绝符号链接。 */
export async function saveAcademicConfig(
  folderPath: string,
  patch: AcademicConfigPatch,
): Promise<AcademicConfig> {
  await assertNoSymlinks(folderPath, [".wordhub", "academic.json"]);
  const current = await loadAcademicConfig(folderPath);
  const next = normalizeConfig({
    ...current,
    ...(patch.scenario !== undefined ? { scenario: patch.scenario } : {}),
    ...(patch.manuscriptDir !== undefined
      ? { manuscriptDir: patch.manuscriptDir }
      : {}),
    ...(patch.mounts !== undefined ? { mounts: patch.mounts } : {}),
    ...(patch.templatePath !== undefined
      ? { templatePath: patch.templatePath ?? undefined }
      : {}),
  });
  const dir = path.join(path.resolve(folderPath), ".wordhub");
  const file = path.join(dir, "academic.json");
  await mkdir(dir, { recursive: true });
  await assertNoSymlinks(folderPath, [".wordhub", "academic.json"]);
  const temporary = `${file}.${randomUUID()}.tmp`;
  try {
    await writeFile(temporary, `${JSON.stringify(next, null, 2)}\n`, "utf8");
    await replaceFile(temporary, file);
  } catch (error) {
    await rm(temporary, { force: true }).catch(() => undefined);
    throw error;
  }
  return next;
}
