import {
  lstat,
  open,
  readdir,
  readFile,
  realpath,
  stat,
} from "node:fs/promises";
import path from "node:path";
import type { AcademicConfig, AcademicMount } from "./config.js";

export const ALWAYS_BLOCKED_DIRS = new Set([".git", ".wordhub"]);

export const DEFAULT_IGNORED_DIRS = new Set([
  ".git",
  ".wordhub",
  "node_modules",
  "dist",
  "build",
  "out",
  ".next",
  ".nuxt",
  ".venv",
  "venv",
  "__pycache__",
  ".pytest_cache",
  ".mypy_cache",
  ".tox",
  "target",
  ".gradle",
  ".idea",
  ".vs",
  "coverage",
  ".turbo",
  ".cache",
  "vendor",
]);

export const BINARY_EXTENSIONS = new Set([
  ".png",
  ".jpg",
  ".jpeg",
  ".gif",
  ".webp",
  ".ico",
  ".bmp",
  ".tif",
  ".tiff",
  ".zip",
  ".tar",
  ".gz",
  ".tgz",
  ".bz2",
  ".xz",
  ".7z",
  ".rar",
  ".exe",
  ".dll",
  ".so",
  ".dylib",
  ".lib",
  ".a",
  ".o",
  ".obj",
  ".class",
  ".jar",
  ".pyc",
  ".pyo",
  ".pyd",
  ".wasm",
  ".woff",
  ".woff2",
  ".ttf",
  ".otf",
  ".eot",
  ".mp3",
  ".mp4",
  ".wav",
  ".flac",
  ".ogg",
  ".avi",
  ".mkv",
  ".mov",
  ".pdf",
  ".doc",
  ".docx",
  ".xls",
  ".xlsx",
  ".ppt",
  ".pptx",
  ".db",
  ".sqlite",
  ".sqlite3",
  ".pt",
  ".pth",
  ".onnx",
  ".bin",
  ".npy",
  ".npz",
  ".h5",
  ".hdf5",
  ".parquet",
  ".feather",
  ".arrow",
]);

export const MAX_SEARCH_FILE_BYTES = 512 * 1024;
export const MAX_READ_FILE_BYTES = 2 * 1024 * 1024;
export const DEFAULT_READ_LINES = 200;
export const MAX_READ_LINES = 500;
export const MAX_READ_OUTPUT_CHARS = 32_000;
export const DEFAULT_TREE_DEPTH = 3;
export const MAX_TREE_DEPTH = 6;
export const DEFAULT_TREE_ENTRIES = 200;
export const MAX_TREE_ENTRIES = 500;
export const DEFAULT_SEARCH_RESULTS = 40;
export const MAX_SEARCH_RESULTS = 100;
export const MAX_SEARCH_SCANNED_FILES = 2000;

export type WorkspaceRootRef = "project" | `mount:${string}`;

export interface WorkspaceRootInfo {
  id: string;
  label: string;
  kind: "project" | "mount";
  path: string;
  readonly: true;
  available: boolean;
}

export interface WorkspaceTreeEntry {
  root: string;
  path: string;
  citationPath: string;
  name: string;
  kind: "directory" | "file";
  size?: number;
}

export interface WorkspaceTreeResult {
  root: string;
  basePath: string;
  entries: WorkspaceTreeEntry[];
  truncated: boolean;
  totalShown: number;
  roots: WorkspaceRootInfo[];
}

export interface WorkspaceSearchMatch {
  root: string;
  path: string;
  citationPath: string;
  line: number;
  text: string;
}

export interface WorkspaceSearchResult {
  query: string;
  root: string;
  matches: WorkspaceSearchMatch[];
  truncated: boolean;
  scannedFiles: number;
}

export interface WorkspaceReadResult {
  root: string;
  path: string;
  citationPath: string;
  startLine: number;
  endLine: number;
  totalLines: number;
  hasMore: boolean;
  binary: boolean;
  content: string;
  numberedContent: string;
  notice?: string;
}

interface ResolvedRoot {
  ref: WorkspaceRootRef;
  label: string;
  kind: "project" | "mount";
  declaredPath: string;
  realPath: string;
}

interface GitignoreRule {
  baseDir: string;
  negated: boolean;
  dirOnly: boolean;
  anchored: boolean;
  matcher: RegExp;
}

const WINDOWS_DRIVE_RE = /^[a-zA-Z]:/u;
const MOUNT_PREFIX_RE = /^mount:([a-zA-Z0-9_-]+)(?:\/(.*))?$/u;
const MAX_LINE_PREVIEW_CHARS = 240;
const BINARY_SAMPLE_BYTES = 8192;

/** 根据目录名称生成合法且不重复的挂载标识。 */
export function createMountId(
  label: string,
  existingIds: ReadonlySet<string>,
): string {
  const ascii = label
    .normalize("NFKD")
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/gu, "-")
    .replace(/^-+|-+$/gu, "")
    .slice(0, 48);
  const base = ascii || "mount";
  if (!existingIds.has(base)) return base;
  for (let index = 2; index < 10_000; index += 1) {
    const candidate = `${base.slice(0, 56)}-${index}`;
    if (!existingIds.has(candidate)) return candidate;
  }
  throw new Error("挂载标识数量已达上限");
}

/** 规范化相对路径并拒绝绝对路径、空字符与上级目录跳转。 */
export function normalizeRelPath(raw: string): string {
  if (raw.includes("\0")) throw new Error("路径包含非法空字符");
  const trimmed = raw.trim().replaceAll("\\", "/");
  if (!trimmed || trimmed === ".") return "";
  if (
    trimmed.startsWith("/") ||
    trimmed.startsWith("//") ||
    WINDOWS_DRIVE_RE.test(trimmed)
  ) {
    throw new Error(`工作区工具仅接受相对路径：${raw}`);
  }
  const stripped = trimmed.replace(/^(?:\.\/)+/u, "").replace(/\/+$/u, "");
  if (!stripped || stripped === ".") return "";
  const parts = stripped.split("/");
  const clean: string[] = [];
  for (const part of parts) {
    if (!part || part === ".") continue;
    if (part === "..") {
      throw new Error(`不允许上级目录跳转（..）：${raw}`);
    }
    clean.push(part);
  }
  return clean.join("/");
}

/** 验证真实路径是否严格位于真实根目录内部（拒绝符号链接逃逸）。 */
export function isInsideRealRoot(
  rootReal: string,
  targetReal: string,
): boolean {
  const normalizedRoot = path.resolve(rootReal);
  const normalizedTarget = path.resolve(targetReal);
  const comparableRoot =
    process.platform === "win32"
      ? normalizedRoot.toLowerCase()
      : normalizedRoot;
  const comparableTarget =
    process.platform === "win32"
      ? normalizedTarget.toLowerCase()
      : normalizedTarget;
  const rel = path.relative(comparableRoot, comparableTarget);
  if (rel === "") return true;
  if (rel === ".." || rel.startsWith(`..${path.sep}`)) return false;
  return !path.isAbsolute(rel);
}

/** 解析 `mount:<id>/...` 路径前缀并校验与显式 `root` 参数的一致性。 */
export function parseWorkspacePath(
  rawPath: string,
  explicitRoot?: string,
): { root: WorkspaceRootRef; relPath: string } {
  const cleaned = rawPath.trim().replaceAll("\\", "/");
  const match = MOUNT_PREFIX_RE.exec(cleaned);
  if (match?.[1]) {
    const inferredRoot: WorkspaceRootRef = `mount:${match[1]}`;
    if (explicitRoot && explicitRoot !== inferredRoot) {
      throw new Error(
        `路径前缀指定的根目录（${inferredRoot}）与 root 参数（${explicitRoot}）不一致`,
      );
    }
    return {
      root: inferredRoot,
      relPath: normalizeRelPath(match[2] ?? ""),
    };
  }
  const root = normalizeRootRef(explicitRoot ?? "project");
  return {
    root,
    relPath: normalizeRelPath(cleaned),
  };
}

function normalizeRootRef(root: string): WorkspaceRootRef {
  if (root === "project") return "project";
  if (/^mount:[a-zA-Z0-9_-]{1,64}$/u.test(root)) {
    return root as WorkspaceRootRef;
  }
  throw new Error(`无效的工作区根目录标识：${root}`);
}

function assertNotBlockedPath(root: WorkspaceRootRef, relPath: string): void {
  if (!relPath) return;
  const first = relPath.split("/")[0]?.toLowerCase() ?? "";
  if (first === ".git") {
    throw new Error(`不允许访问受保护目录 .git：${relPath}`);
  }
  if (root === "project" && first === ".wordhub") {
    throw new Error(`不允许通过工作区工具访问 .wordhub 内部目录：${relPath}`);
  }
}

async function resolveRootInfo(
  projectPath: string,
  mounts: readonly AcademicMount[],
  root: string,
): Promise<ResolvedRoot> {
  const ref = normalizeRootRef(root);
  if (ref === "project") {
    const declaredPath = path.resolve(projectPath);
    const info = await stat(declaredPath).catch(() => undefined);
    if (!info?.isDirectory()) throw new Error("项目根目录不存在或不可访问");
    const realPath = await realpath(declaredPath);
    return {
      ref,
      label: path.basename(declaredPath) || "当前项目",
      kind: "project",
      declaredPath,
      realPath,
    };
  }
  const mountId = ref.slice("mount:".length);
  const mount = mounts.find((item) => item.id === mountId);
  if (!mount) throw new Error(`未找到外部挂载目录：${ref}`);
  const declaredPath = path.resolve(mount.path);
  const info = await stat(declaredPath).catch(() => undefined);
  if (!info?.isDirectory()) {
    throw new Error(`挂载目录不可用或不存在：${mount.label}（${mount.path}）`);
  }
  const realPath = await realpath(declaredPath);
  return {
    ref,
    label: mount.label,
    kind: "mount",
    declaredPath,
    realPath,
  };
}

/** 列出当前项目仓与全部外部只读挂载根目录及其可用状态。 */
export async function listWorkspaceRoots(
  projectPath: string,
  mounts: readonly AcademicMount[],
): Promise<WorkspaceRootInfo[]> {
  const projectAbs = path.resolve(projectPath);
  const projectStat = await stat(projectAbs).catch(() => undefined);
  const roots: WorkspaceRootInfo[] = [
    {
      id: "project",
      label: path.basename(projectAbs) || "当前项目",
      kind: "project",
      path: projectAbs,
      readonly: true,
      available: Boolean(projectStat?.isDirectory()),
    },
  ];
  for (const mount of mounts) {
    const abs = path.resolve(mount.path);
    const info = await stat(abs).catch(() => undefined);
    roots.push({
      id: `mount:${mount.id}`,
      label: mount.label,
      kind: "mount",
      path: abs,
      readonly: true,
      available: Boolean(info?.isDirectory()),
    });
  }
  return roots;
}

/** 校验并解析工作区或挂载目录内目标路径的真实磁盘位置，阻止路径穿越与符号链接逃逸。 */
export async function resolveWorkspaceFilePath(
  projectPath: string,
  mounts: readonly AcademicMount[],
  rawPath: string,
  explicitRoot?: string,
): Promise<{
  root: WorkspaceRootRef;
  relPath: string;
  citationPath: string;
  absolutePath: string;
}> {
  const parsed = parseWorkspacePath(rawPath, explicitRoot);
  assertNotBlockedPath(parsed.root, parsed.relPath);
  const resolvedRoot = await resolveRootInfo(projectPath, mounts, parsed.root);
  let current = resolvedRoot.realPath;
  if (parsed.relPath) {
    for (const segment of parsed.relPath.split("/")) {
      current = path.join(current, segment);
      const linkInfo = await lstat(current).catch(
        (error: NodeJS.ErrnoException) => {
          if (error.code === "ENOENT") return undefined;
          throw error;
        },
      );
      if (!linkInfo) throw new Error(`文件或目录不存在：${rawPath}`);
      if (linkInfo.isSymbolicLink()) {
        const targetReal = await realpath(current);
        if (!isInsideRealRoot(resolvedRoot.realPath, targetReal)) {
          throw new Error(
            `路径包含指向根目录外部的符号链接，已拒绝：${rawPath}`,
          );
        }
      }
    }
  }
  const finalReal = await realpath(current);
  if (!isInsideRealRoot(resolvedRoot.realPath, finalReal)) {
    throw new Error(`路径越界到根目录之外，已拒绝：${rawPath}`);
  }
  const citationPath =
    parsed.root === "project"
      ? parsed.relPath
      : parsed.relPath
        ? `${parsed.root}/${parsed.relPath}`
        : parsed.root;
  return {
    root: parsed.root,
    relPath: parsed.relPath,
    citationPath,
    absolutePath: finalReal,
  };
}

function globToRegExp(pattern: string, anchored: boolean): RegExp {
  let out = anchored ? "^" : "(?:^|/)";
  for (let i = 0; i < pattern.length; i += 1) {
    const ch = pattern[i] ?? "";
    if (ch === "*") {
      if (pattern[i + 1] === "*") {
        if (pattern[i + 2] === "/") {
          out += "(?:.*/)?";
          i += 2;
        } else {
          out += ".*";
          i += 1;
        }
      } else {
        out += "[^/]*";
      }
      continue;
    }
    if (ch === "?") {
      out += "[^/]";
      continue;
    }
    if (ch === "\\" && i + 1 < pattern.length) {
      i += 1;
      out += (pattern[i] ?? "").replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");
      continue;
    }
    if (ch === "[") {
      const close = pattern.indexOf("]", i + 1);
      if (close > i + 1) {
        const body = pattern.slice(i + 1, close).replace(/^!/u, "^");
        out += `[${body}]`;
        i = close;
        continue;
      }
    }
    out += ch.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");
  }
  out += "$";
  return new RegExp(out, process.platform === "win32" ? "iu" : "u");
}

function parseGitignore(content: string, baseDir: string): GitignoreRule[] {
  const rules: GitignoreRule[] = [];
  for (const rawLine of content.split(/\r?\n/u)) {
    let line = rawLine.replace(/^\uFEFF/u, "");
    if (!line.trim() || line.trimStart().startsWith("#")) continue;
    line = line.replace(/(?<!\\)\s+$/u, "");
    if (!line) continue;
    let negated = false;
    if (line.startsWith("!")) {
      negated = true;
      line = line.slice(1);
    } else if (line.startsWith("\\#") || line.startsWith("\\!")) {
      line = line.slice(1);
    }
    if (!line) continue;
    let dirOnly = false;
    if (line.endsWith("/")) {
      dirOnly = true;
      line = line.slice(0, -1);
    }
    if (!line) continue;
    const hadLeadingSlash = line.startsWith("/");
    if (hadLeadingSlash) line = line.slice(1);
    const anchored = hadLeadingSlash || line.includes("/");
    rules.push({
      baseDir,
      negated,
      dirOnly,
      anchored,
      matcher: globToRegExp(line, true),
    });
  }
  return rules;
}

function isIgnoredByRules(
  relPath: string,
  name: string,
  isDir: boolean,
  rules: readonly GitignoreRule[],
): boolean {
  let ignored = false;
  for (const rule of rules) {
    if (rule.dirOnly && !isDir) continue;
    const subPath = rule.baseDir
      ? relPath.startsWith(`${rule.baseDir}/`)
        ? relPath.slice(rule.baseDir.length + 1)
        : undefined
      : relPath;
    if (subPath === undefined) continue;
    const candidate = rule.anchored ? subPath : name;
    if (rule.matcher.test(candidate)) {
      ignored = !rule.negated;
    }
  }
  return ignored;
}

async function readLocalGitignore(
  dirPath: string,
  baseDir: string,
): Promise<GitignoreRule[]> {
  const gitignorePath = path.join(dirPath, ".gitignore");
  const info = await lstat(gitignorePath).catch(() => undefined);
  if (!info?.isFile() || info.size > 256 * 1024) return [];
  const text = await readFile(gitignorePath, "utf8").catch(() => undefined);
  return text ? parseGitignore(text, baseDir) : [];
}

/** 采样前 8KB 判断缓冲区是否可能是二进制数据。 */
export function isBinaryBuffer(buffer: Buffer): boolean {
  const sampleLength = Math.min(buffer.length, BINARY_SAMPLE_BYTES);
  if (sampleLength === 0) return false;
  let controlCount = 0;
  for (let i = 0; i < sampleLength; i += 1) {
    const byte = buffer[i] ?? 0;
    if (byte === 0) return true;
    if (byte < 32 && byte !== 9 && byte !== 10 && byte !== 13 && byte !== 12) {
      controlCount += 1;
    }
  }
  return controlCount / sampleLength > 0.3;
}

function isBinaryExtension(filePath: string): boolean {
  const ext = path.extname(filePath).toLowerCase();
  return ext ? BINARY_EXTENSIONS.has(ext) : false;
}

function compileFileGlob(glob?: string): {
  matches: (relPath: string, fileName: string) => boolean;
} {
  const trimmed = glob?.trim().replaceAll("\\", "/");
  if (!trimmed) return { matches: () => true };
  const anchored = trimmed.includes("/");
  const clean = trimmed.replace(/^(?:\.\/|\/)+/u, "");
  const regex = globToRegExp(clean, anchored);
  return {
    matches: (relPath, fileName) =>
      anchored ? regex.test(relPath) : regex.test(fileName),
  };
}

function compareTreeEntries(
  left: { isDirectory: () => boolean; name: string },
  right: { isDirectory: () => boolean; name: string },
): number {
  const leftDir = left.isDirectory() ? 0 : 1;
  const rightDir = right.isDirectory() ? 0 : 1;
  if (leftDir !== rightDir) return leftDir - rightDir;
  return left.name.localeCompare(right.name, "zh-CN");
}

function formatCitationPath(root: WorkspaceRootRef, relPath: string): string {
  return root === "project" ? relPath : `${root}/${relPath}`;
}

async function collectGitignoreAncestors(
  rootReal: string,
  relDir: string,
): Promise<GitignoreRule[]> {
  const rules = [...(await readLocalGitignore(rootReal, ""))];
  if (!relDir) return rules;
  let currentDir = rootReal;
  let currentRel = "";
  for (const segment of relDir.split("/")) {
    currentDir = path.join(currentDir, segment);
    currentRel = currentRel ? `${currentRel}/${segment}` : segment;
    rules.push(...(await readLocalGitignore(currentDir, currentRel)));
  }
  return rules;
}

/** 列出当前代码仓或已挂载外部只读目录的过滤后文件树（跳过符号链接与忽略目录）。 */
export async function listWorkspaceTree(
  projectPath: string,
  mounts: readonly AcademicMount[],
  options?: {
    root?: string;
    path?: string;
    maxDepth?: number;
    maxEntries?: number;
    includeIgnored?: boolean;
    excludeDirs?: readonly string[];
  },
): Promise<WorkspaceTreeResult> {
  const roots = await listWorkspaceRoots(projectPath, mounts);
  const parsed = options?.path
    ? parseWorkspacePath(options.path, options.root)
    : { root: normalizeRootRef(options?.root ?? "project"), relPath: "" };
  const maxDepth = Math.min(
    Math.max(1, Math.floor(options?.maxDepth ?? DEFAULT_TREE_DEPTH)),
    MAX_TREE_DEPTH,
  );
  const maxEntries = Math.min(
    Math.max(1, Math.floor(options?.maxEntries ?? DEFAULT_TREE_ENTRIES)),
    MAX_TREE_ENTRIES,
  );
  const includeIgnored = options?.includeIgnored === true;
  const excludedTopDirs = new Set(
    (options?.excludeDirs ?? [])
      .map((dir) => normalizeRelPath(dir))
      .filter(Boolean),
  );

  const rootInfo = await resolveRootInfo(projectPath, mounts, parsed.root);
  const startLocation = await resolveWorkspaceFilePath(
    projectPath,
    mounts,
    parsed.relPath || ".",
    parsed.root,
  );
  const startStat = await stat(startLocation.absolutePath);
  if (!startStat.isDirectory()) {
    throw new Error(`指定路径不是目录：${options?.path ?? "."}`);
  }

  const initialRules = includeIgnored
    ? []
    : await collectGitignoreAncestors(rootInfo.realPath, parsed.relPath);

  const entries: WorkspaceTreeEntry[] = [];
  let truncated = false;

  async function walk(
    absDir: string,
    relDir: string,
    depth: number,
    rules: readonly GitignoreRule[],
  ): Promise<void> {
    if (entries.length >= maxEntries) {
      truncated = true;
      return;
    }
    const dirEntries = await readdir(absDir, { withFileTypes: true }).catch(
      () => [],
    );
    dirEntries.sort(compareTreeEntries);

    for (const entry of dirEntries) {
      if (entries.length >= maxEntries) {
        truncated = true;
        return;
      }
      if (entry.isSymbolicLink()) continue;
      const isDir = entry.isDirectory();
      const isFile = entry.isFile();
      if (!isDir && !isFile) continue;

      const lower = entry.name.toLowerCase();
      if (lower === ".git") continue;
      if (parsed.root === "project" && lower === ".wordhub") continue;

      const relPath = relDir ? `${relDir}/${entry.name}` : entry.name;
      if (isDir && excludedTopDirs.has(relPath)) continue;
      if (!includeIgnored) {
        if (isDir && DEFAULT_IGNORED_DIRS.has(lower)) continue;
        if (isIgnoredByRules(relPath, entry.name, isDir, rules)) continue;
      }

      const fullPath = path.join(absDir, entry.name);
      const fileSize = isFile
        ? (await stat(fullPath).catch(() => undefined))?.size
        : undefined;

      entries.push({
        root: parsed.root,
        path: relPath,
        citationPath: formatCitationPath(parsed.root, relPath),
        name: entry.name,
        kind: isDir ? "directory" : "file",
        ...(fileSize !== undefined ? { size: fileSize } : {}),
      });

      if (isDir && depth < maxDepth) {
        const nestedRules = includeIgnored
          ? []
          : [...rules, ...(await readLocalGitignore(fullPath, relPath))];
        await walk(fullPath, relPath, depth + 1, nestedRules);
      }
    }
  }

  await walk(startLocation.absolutePath, parsed.relPath, 1, initialRules);
  return {
    root: parsed.root,
    basePath: parsed.relPath,
    entries,
    truncated,
    totalShown: entries.length,
    roots,
  };
}

/** 在当前代码仓和/或外部只读挂载目录内全文检索文本内容。 */
export async function searchWorkspace(
  projectPath: string,
  mounts: readonly AcademicMount[],
  options: {
    query: string;
    root?: string;
    path?: string;
    glob?: string;
    caseSensitive?: boolean;
    maxResults?: number;
    includeIgnored?: boolean;
  },
): Promise<WorkspaceSearchResult> {
  const query = options.query.trim();
  if (!query) throw new Error("搜索关键词不能为空");
  const requestedRoot = options.root?.trim() || "all";
  const maxResults = Math.min(
    Math.max(1, Math.floor(options.maxResults ?? DEFAULT_SEARCH_RESULTS)),
    MAX_SEARCH_RESULTS,
  );
  const includeIgnored = options.includeIgnored === true;
  const caseSensitive = options.caseSensitive === true;
  const needle = caseSensitive ? query : query.toLowerCase();
  const globFilter = compileFileGlob(options.glob);

  let targetRoots: WorkspaceRootRef[];
  let initialRelPath = "";
  if (options.path) {
    const parsed = parseWorkspacePath(
      options.path,
      requestedRoot === "all" ? undefined : requestedRoot,
    );
    targetRoots = [parsed.root];
    initialRelPath = parsed.relPath;
  } else if (requestedRoot === "all") {
    targetRoots = [
      "project",
      ...mounts.map((mount) => `mount:${mount.id}` as WorkspaceRootRef),
    ];
  } else {
    targetRoots = [normalizeRootRef(requestedRoot)];
  }

  const matches: WorkspaceSearchMatch[] = [];
  let truncated = false;
  let scannedFiles = 0;

  async function scanRoot(rootRef: WorkspaceRootRef, relStart: string) {
    let rootInfo: ResolvedRoot;
    try {
      rootInfo = await resolveRootInfo(projectPath, mounts, rootRef);
    } catch (error) {
      if (requestedRoot !== "all" || options.path) throw error;
      return;
    }

    const startLocation = await resolveWorkspaceFilePath(
      projectPath,
      mounts,
      relStart || ".",
      rootRef,
    );
    const startStat = await stat(startLocation.absolutePath);
    if (startStat.isFile()) {
      await scanSingleFile(
        rootRef,
        startLocation.relPath,
        startLocation.absolutePath,
        startStat.size,
      );
      return;
    }
    if (!startStat.isDirectory()) return;

    const baseRules = includeIgnored
      ? []
      : await collectGitignoreAncestors(rootInfo.realPath, relStart);

    async function walk(
      absDir: string,
      relDir: string,
      rules: readonly GitignoreRule[],
    ): Promise<void> {
      if (
        matches.length >= maxResults ||
        scannedFiles >= MAX_SEARCH_SCANNED_FILES
      ) {
        truncated = true;
        return;
      }
      const dirEntries = await readdir(absDir, { withFileTypes: true }).catch(
        () => [],
      );
      dirEntries.sort(compareTreeEntries);
      for (const entry of dirEntries) {
        if (
          matches.length >= maxResults ||
          scannedFiles >= MAX_SEARCH_SCANNED_FILES
        ) {
          truncated = true;
          return;
        }
        if (entry.isSymbolicLink()) continue;
        const isDir = entry.isDirectory();
        const isFile = entry.isFile();
        if (!isDir && !isFile) continue;

        const lower = entry.name.toLowerCase();
        if (lower === ".git") continue;
        if (rootRef === "project" && lower === ".wordhub") continue;

        const relPath = relDir ? `${relDir}/${entry.name}` : entry.name;
        if (!includeIgnored) {
          if (isDir && DEFAULT_IGNORED_DIRS.has(lower)) continue;
          if (isIgnoredByRules(relPath, entry.name, isDir, rules)) continue;
        }

        const fullPath = path.join(absDir, entry.name);
        if (isDir) {
          const nestedRules = includeIgnored
            ? []
            : [...rules, ...(await readLocalGitignore(fullPath, relPath))];
          await walk(fullPath, relPath, nestedRules);
        } else {
          if (!globFilter.matches(relPath, entry.name)) continue;
          const fileStat = await stat(fullPath).catch(() => undefined);
          if (!fileStat?.isFile()) continue;
          await scanSingleFile(rootRef, relPath, fullPath, fileStat.size);
        }
      }
    }

    await walk(startLocation.absolutePath, relStart, baseRules);
  }

  async function scanSingleFile(
    rootRef: WorkspaceRootRef,
    relPath: string,
    absPath: string,
    size: number,
  ): Promise<void> {
    if (size === 0 || size > MAX_SEARCH_FILE_BYTES) return;
    if (isBinaryExtension(relPath)) return;
    if (scannedFiles >= MAX_SEARCH_SCANNED_FILES) {
      truncated = true;
      return;
    }
    scannedFiles += 1;
    const raw = await readFile(absPath).catch(() => undefined);
    if (!raw || isBinaryBuffer(raw)) return;
    const lines = raw.toString("utf8").split(/\r?\n/u);
    for (let index = 0; index < lines.length; index += 1) {
      const lineText = lines[index] ?? "";
      const haystack = caseSensitive ? lineText : lineText.toLowerCase();
      if (!haystack.includes(needle)) continue;
      matches.push({
        root: rootRef,
        path: relPath,
        citationPath: formatCitationPath(rootRef, relPath),
        line: index + 1,
        text:
          lineText.length > MAX_LINE_PREVIEW_CHARS
            ? `${lineText.slice(0, MAX_LINE_PREVIEW_CHARS)}...`
            : lineText,
      });
      if (matches.length >= maxResults) {
        truncated = true;
        return;
      }
    }
  }

  for (const rootRef of targetRoots) {
    if (
      matches.length >= maxResults ||
      scannedFiles >= MAX_SEARCH_SCANNED_FILES
    ) {
      truncated = true;
      break;
    }
    await scanRoot(rootRef, initialRelPath);
  }

  return {
    query,
    root: requestedRoot,
    matches,
    truncated,
    scannedFiles,
  };
}

/** 只读读取工作区或挂载目录内文件的指定行区间。 */
export async function readWorkspaceFile(
  projectPath: string,
  mounts: readonly AcademicMount[],
  options: {
    path: string;
    root?: string;
    startLine?: number;
    endLine?: number;
  },
): Promise<WorkspaceReadResult> {
  const located = await resolveWorkspaceFilePath(
    projectPath,
    mounts,
    options.path,
    options.root,
  );
  if (!located.relPath) {
    throw new Error("请提供具体的文件相对路径，浏览目录请使用 workspace.tree");
  }
  const info = await stat(located.absolutePath);
  if (!info.isFile()) {
    throw new Error(
      `目标不是普通文件（查看目录请用 workspace.tree）：${options.path}`,
    );
  }
  if (info.size > MAX_READ_FILE_BYTES) {
    throw new Error(
      `文件过大（${Math.ceil(info.size / 1024)} KB），超出单次只读上限（${MAX_READ_FILE_BYTES / 1024} KB）`,
    );
  }

  if (isBinaryExtension(located.relPath)) {
    return {
      root: located.root,
      path: located.relPath,
      citationPath: located.citationPath,
      startLine: 1,
      endLine: 0,
      totalLines: 0,
      hasMore: false,
      binary: true,
      content: "",
      numberedContent: "",
      notice: "二进制文件，暂不支持文本预览",
    };
  }

  const handle = await open(located.absolutePath, "r");
  let data: Buffer;
  try {
    const sample = Buffer.alloc(Math.min(info.size, BINARY_SAMPLE_BYTES));
    await handle.read(sample, 0, sample.length, 0);
    if (isBinaryBuffer(sample)) {
      return {
        root: located.root,
        path: located.relPath,
        citationPath: located.citationPath,
        startLine: 1,
        endLine: 0,
        totalLines: 0,
        hasMore: false,
        binary: true,
        content: "",
        numberedContent: "",
        notice: "二进制文件，暂不支持文本预览",
      };
    }
    data = await readFile(located.absolutePath);
  } finally {
    await handle.close();
  }

  const lines = data.toString("utf8").split(/\r?\n/u);
  const totalLines = lines.length;
  const startLine = Math.max(1, Math.floor(options.startLine ?? 1));
  if (startLine > totalLines && totalLines > 0) {
    return {
      root: located.root,
      path: located.relPath,
      citationPath: located.citationPath,
      startLine,
      endLine: totalLines,
      totalLines,
      hasMore: false,
      binary: false,
      content: "",
      numberedContent: "",
      notice: `起始行 ${startLine} 超出总行数（${totalLines}）`,
    };
  }

  const requestedEnd =
    options.endLine !== undefined
      ? Math.max(startLine, Math.floor(options.endLine))
      : startLine + DEFAULT_READ_LINES - 1;
  const clampedEnd = Math.min(
    totalLines,
    requestedEnd,
    startLine + MAX_READ_LINES - 1,
  );

  const selectedLines: string[] = [];
  const numberedLines: string[] = [];
  let charCount = 0;
  let actualEnd = startLine - 1;
  let charTruncated = false;

  for (let lineNo = startLine; lineNo <= clampedEnd; lineNo += 1) {
    const line = lines[lineNo - 1] ?? "";
    const numbered = `${lineNo}: ${line}`;
    if (
      selectedLines.length > 0 &&
      charCount + numbered.length + 1 > MAX_READ_OUTPUT_CHARS
    ) {
      charTruncated = true;
      break;
    }
    selectedLines.push(line);
    numberedLines.push(numbered);
    charCount += numbered.length + 1;
    actualEnd = lineNo;
  }

  const hasMore = actualEnd < totalLines;
  const notice = charTruncated
    ? `输出达到字符上限（${MAX_READ_OUTPUT_CHARS}），请传 startLine=${actualEnd + 1} 续读`
    : requestedEnd > clampedEnd && actualEnd < totalLines
      ? `单次最多返回 ${MAX_READ_LINES} 行，请传 startLine=${actualEnd + 1} 续读`
      : undefined;

  return {
    root: located.root,
    path: located.relPath,
    citationPath: located.citationPath,
    startLine,
    endLine: Math.max(actualEnd, startLine - 1),
    totalLines,
    hasMore,
    binary: false,
    content: selectedLines.join("\n"),
    numberedContent: numberedLines.join("\n"),
    ...(notice ? { notice } : {}),
  };
}

/** 供引文校验器使用：按与工作区工具一致的安全边界读取 UTF-8 文本（支持 `mount:<id>/...`）。 */
export async function readWorkspaceTextForCitation(
  projectPath: string,
  mounts: readonly AcademicMount[],
  source: string,
): Promise<string> {
  const located = await resolveWorkspaceFilePath(projectPath, mounts, source);
  if (!located.relPath) {
    throw new Error(`出处「${source}」必须指向具体文件`);
  }
  const info = await stat(located.absolutePath);
  if (!info.isFile()) {
    throw new Error(`出处「${source}」不是普通文件`);
  }
  if (info.size > MAX_READ_FILE_BYTES) {
    throw new Error(`出处「${source}」文件过大`);
  }
  if (isBinaryExtension(located.relPath)) {
    throw new Error(`出处「${source}」是二进制文件，无法引用文本`);
  }
  const raw = await readFile(located.absolutePath);
  if (isBinaryBuffer(raw)) {
    throw new Error(`出处「${source}」是二进制文件，无法引用文本`);
  }
  return raw.toString("utf8");
}

/** 生成注入到 `academic-brief` 的简洁只读工作区与挂载目录概览。 */
export async function summarizeAcademicWorkspace(
  projectPath: string,
  config: AcademicConfig,
): Promise<string> {
  const MAX_SUMMARY_CHARS = 1200;
  const lines: string[] = [];
  const projectTree = await listWorkspaceTree(projectPath, config.mounts, {
    root: "project",
    maxDepth: 2,
    maxEntries: 25,
    excludeDirs: [config.manuscriptDir, "chapters"],
  }).catch(() => undefined);

  if (projectTree) {
    const projectItems = projectTree.entries.map((entry) =>
      entry.kind === "directory" ? `${entry.path}/` : entry.path,
    );
    lines.push(
      projectItems.length
        ? `项目工作区可读结构（root="project"，已排除文稿与忽略目录）：${projectItems.join("、")}${projectTree.truncated ? " 等" : ""}`
        : `项目工作区可读结构（root="project"）：暂无代码或资料文件`,
    );
  }

  for (const mount of config.mounts) {
    const mountRoot: WorkspaceRootRef = `mount:${mount.id}`;
    const tree = await listWorkspaceTree(projectPath, config.mounts, {
      root: mountRoot,
      maxDepth: 2,
      maxEntries: 15,
    }).catch(() => undefined);
    if (!tree) {
      lines.push(`外部只读挂载 ${mount.label}（${mountRoot}）：当前不可访问`);
      continue;
    }
    const mountItems = tree.entries.map((entry) =>
      entry.kind === "directory" ? `${entry.path}/` : entry.path,
    );
    lines.push(
      mountItems.length
        ? `外部只读挂载 ${mount.label}（${mountRoot}）：${mountItems.join("、")}${tree.truncated ? " 等" : ""}`
        : `外部只读挂载 ${mount.label}（${mountRoot}）：空目录`,
    );
  }

  const text = lines.join("\n");
  if (text.length <= MAX_SUMMARY_CHARS) return text;
  return `${text.slice(0, MAX_SUMMARY_CHARS - 1)}…`;
}
