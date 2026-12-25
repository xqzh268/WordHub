import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { pathToFileURL } from "node:url";
import type {
  CcSwitchCandidatePayload,
  CommandPayloads,
  CommandResults,
  CustomProviderApiPayload,
  ProviderModelInputPayload,
} from "@wordhub/contracts";
import { parse as parseToml } from "smol-toml";
import { catalogEntryToInput } from "../shared/model-input.js";
import { m } from "../i18n";

/**
 * 从 CC Switch 读取服务商配置。只读打开它的数据库，绝不写入它的目录，也不执行库里的脚本。
 * 明文密钥只在本模块与调用它的主进程代码之间传递，不进入候选列表、日志或错误信息。
 */

type Json = Record<string, unknown>;
type ScanResult = CommandResults["settings.scanCcSwitch"];
type ProviderListResult = CommandResults["settings.providers"];
type ImportItem = CommandPayloads["settings.importCcSwitch"]["items"][number];
type ImportResult =
  CommandResults["settings.importCcSwitch"]["results"][number];
type CustomProviderPayload = NonNullable<
  CommandPayloads["settings.addProvider"]["custom"]
>;

/** 候选与密钥分开存放，避免把密钥随候选一起返回给界面。 */
export type CcSwitchEntry = {
  candidate: CcSwitchCandidatePayload;
  secret: string;
};
export type CcSwitchData = {
  found: boolean;
  path: string;
  entries: CcSwitchEntry[];
  skipped: ScanResult["skipped"];
  error?: string;
};

type Parsed = {
  baseUrl: string;
  api: CustomProviderApiPayload;
  secret: string;
  models: string[];
};

/** 单条配置不能导入的原因；文案会显示在界面上，不得包含配置原文。 */
class SkipError extends Error {}

const OFFICIAL_LOGIN = m("使用官方账号登录，没有可导入的 API 密钥");
const NO_KEY = m("没有填写 API 密钥");
const NO_BASE_URL = m("没有填写接口地址");
const ANTHROPIC_BASE_URL = "https://api.anthropic.com";
const OPENAI_BASE_URL = "https://api.openai.com/v1";
const CUSTOM_APIS: readonly string[] = [
  "openai-completions",
  "openai-responses",
  "anthropic-messages",
];

const record = (value: unknown): Json =>
  value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Json)
    : {};
const text = (value: unknown): string =>
  typeof value === "string" ? value.trim() : "";
const unique = (values: string[]): string[] => [
  ...new Set(values.filter(Boolean)),
];

export function ccSwitchDir(): string {
  return (
    process.env.WORDHUB_CC_SWITCH_DIR || path.join(os.homedir(), ".cc-switch")
  );
}

/** 解析失败时只给固定文案：JSON/TOML 库的报错会带上原文片段，可能含有密钥。 */
function parseJson(value: unknown): Json {
  try {
    const parsed: unknown = JSON.parse(String(value));
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed))
      return parsed as Json;
  } catch {
    // 统一走下面的固定文案
  }
  throw new SkipError(m("配置内容不是有效的 JSON"));
}

function parseConfigToml(value: unknown): Json {
  try {
    return parseToml(text(value)) as Json;
  } catch {
    throw new SkipError(m("配置内容不是有效的 TOML"));
  }
}

function metaApi(meta: Json): CustomProviderApiPayload | undefined {
  const format = text(meta.apiFormat);
  if (!format) return undefined;
  if (format === "anthropic") return "anthropic-messages";
  if (format === "openai_chat") return "openai-completions";
  if (format === "openai_responses") return "openai-responses";
  throw new SkipError(m("暂不支持该接口格式"));
}

function parseClaude(config: Json, meta: Json, official: boolean): Parsed {
  const env = record(config.env);
  const apiKey = text(env.ANTHROPIC_API_KEY);
  const secret = text(env.ANTHROPIC_AUTH_TOKEN) || apiKey;
  let baseUrl = text(env.ANTHROPIC_BASE_URL);
  if (!secret)
    throw new SkipError(official || !baseUrl ? OFFICIAL_LOGIN : NO_KEY);
  // Claude 官方账号的 OAuth 令牌不是 API 密钥。
  if (secret.startsWith("sk-ant-oat")) throw new SkipError(OFFICIAL_LOGIN);
  const api = metaApi(meta) ?? "anthropic-messages";
  if (!baseUrl && api === "anthropic-messages" && secret === apiKey)
    baseUrl = ANTHROPIC_BASE_URL;
  // 这类配置由 CC Switch 转换协议，地址通常只写到域名；OpenAI 协议的调用地址需要 /v1。
  if (api !== "anthropic-messages" && /^https?:\/\/[^/?#]+\/*$/iu.test(baseUrl))
    baseUrl = `${baseUrl.replace(/\/+$/u, "")}/v1`;
  return {
    baseUrl,
    api,
    secret,
    models: [
      env.ANTHROPIC_MODEL,
      env.ANTHROPIC_DEFAULT_OPUS_MODEL,
      env.ANTHROPIC_DEFAULT_SONNET_MODEL,
      env.ANTHROPIC_DEFAULT_HAIKU_MODEL,
      // “[1m]”是 Claude Code 自己的长上下文标记，接口不认识。
    ].map((model) =>
      text(model)
        .replace(/\[1m\]$/iu, "")
        .trim(),
    ),
  };
}

function parseCodex(config: Json, meta: Json, official: boolean): Parsed {
  const auth = record(config.auth);
  const toml = parseConfigToml(config.config);
  const providerName = text(toml.model_provider) || "openai";
  const provider = record(record(toml.model_providers)[providerName]);
  const secret =
    text(provider.experimental_bearer_token) || text(auth.OPENAI_API_KEY);
  let baseUrl = text(provider.base_url);
  if (!secret)
    throw new SkipError(
      official || "tokens" in auth || "auth_mode" in auth || !baseUrl
        ? OFFICIAL_LOGIN
        : NO_KEY,
    );
  if (!baseUrl && providerName === "openai") baseUrl = OPENAI_BASE_URL;
  const wireApi = text(provider.wire_api) || "responses";
  if (wireApi !== "responses" && wireApi !== "chat")
    throw new SkipError(m("暂不支持该接口格式"));
  const catalog = record(config.modelCatalog).models;
  return {
    baseUrl,
    api:
      metaApi(meta) ??
      (wireApi === "chat" ? "openai-completions" : "openai-responses"),
    secret,
    models: [
      text(toml.model),
      ...(Array.isArray(catalog)
        ? catalog.map((item) => text(record(item).model))
        : []),
    ],
  };
}

function parseDsh(config: Json, official: boolean): Parsed {
  const options = record(config.options);
  const api = text(config.api);
  if (!CUSTOM_APIS.includes(api)) throw new SkipError(m("暂不支持该接口格式"));
  const secret = text(options.apiKey);
  if (!secret) throw new SkipError(official ? OFFICIAL_LOGIN : NO_KEY);
  return {
    baseUrl: text(config.baseURL) || text(options.baseURL),
    api: api as CustomProviderApiPayload,
    secret,
    models: Object.entries(record(config.models)).map(
      ([id, model]) => text(record(model).id) || id,
    ),
  };
}

const GROK_BACKENDS: Record<string, CustomProviderApiPayload> = {
  responses: "openai-responses",
  chat: "openai-completions",
  chat_completions: "openai-completions",
};

function parseGrok(config: Json, official: boolean): Parsed {
  const tables = Object.entries(
    record(parseConfigToml(config.config).model),
  ).map(([name, value]) => ({ name, table: record(value) }));
  const main = tables.find(({ table }) => text(table.api_key))?.table;
  if (!main)
    throw new SkipError(
      official || !tables.some(({ table }) => text(table.base_url))
        ? OFFICIAL_LOGIN
        : NO_KEY,
    );
  const api = GROK_BACKENDS[text(main.api_backend) || "chat"];
  if (!api) throw new SkipError(m("暂不支持该接口格式"));
  return {
    baseUrl: text(main.base_url),
    api,
    secret: text(main.api_key),
    // 只收与主配置同一接口、同一密钥的模型。
    models: tables
      .filter(({ table }) =>
        ["base_url", "api_key", "api_backend"].every(
          (field) => text(table[field]) === text(main[field]),
        ),
      )
      .map(({ name, table }) => text(table.model) || name),
  };
}

function normalizeBaseUrl(raw: string, api: CustomProviderApiPayload): URL {
  if (!raw) throw new SkipError(NO_BASE_URL);
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new SkipError(m("接口地址无效"));
  }
  if (url.protocol !== "https:" && url.protocol !== "http:")
    throw new SkipError(m("接口地址不是 http(s) 地址"));
  // 地址会显示在界面上并写入配置文件，不能夹带凭据。
  if (url.username || url.password || url.search || url.hash)
    throw new SkipError(m("接口地址里带有账号或参数，无法导入"));
  let pathname = url.pathname.replace(/\/+$/u, "");
  if (api === "anthropic-messages")
    pathname = pathname.replace(/\/v1$/iu, "").replace(/\/+$/u, "");
  url.pathname = pathname;
  return url;
}

function isLocalHost(hostname: string): boolean {
  return (
    hostname === "localhost" ||
    hostname === "[::1]" ||
    /^127\.\d+\.\d+\.\d+$/u.test(hostname)
  );
}

function parseRow(row: Json, app: string, name: string): CcSwitchEntry {
  const official = text(row.category) === "official";
  let parsed: Parsed;
  if (app === "claude" || app === "claude-desktop" || app === "codex") {
    // meta 只用来判断接口格式，损坏时按默认处理。
    let meta: Json = {};
    try {
      meta = row.meta ? parseJson(row.meta) : {};
    } catch {
      meta = {};
    }
    const config = parseJson(row.settings_config);
    parsed =
      app === "codex"
        ? parseCodex(config, meta, official)
        : parseClaude(config, meta, official);
  } else if (app === "dsh")
    parsed = parseDsh(parseJson(row.settings_config), official);
  else if (app === "grokbuild")
    parsed = parseGrok(parseJson(row.settings_config), official);
  else throw new SkipError(m("暂不支持该类型"));

  const url = normalizeBaseUrl(parsed.baseUrl, parsed.api);
  const baseUrl = url.href.replace(/\/+$/u, "");
  if (baseUrl.includes(parsed.secret))
    throw new SkipError(m("接口地址里带有密钥，无法导入"));
  return {
    secret: parsed.secret,
    candidate: {
      key: `${app}:${String(row.id)}`,
      app,
      name,
      baseUrl,
      api: parsed.api,
      models: unique(parsed.models),
      keyTail: parsed.secret.length >= 12 ? parsed.secret.slice(-4) : "",
      current: Boolean(row.is_current),
      insecure: url.protocol === "http:" && !isLocalHost(url.hostname),
    },
  };
}

/**
 * 只读打开数据库。WAL 模式的库即使只读打开，SQLite 也会在旁边新建 -wal/-shm 文件，
 * 所以没有待合并的 WAL 时用 immutable 打开，保证不在 CC Switch 的目录里留下任何东西。
 */
function openReadOnly(file: string): DatabaseSync {
  const header = Buffer.alloc(20);
  const fd = fs.openSync(file, "r");
  try {
    fs.readSync(fd, header, 0, header.length, 0);
  } finally {
    fs.closeSync(fd);
  }
  const url = pathToFileURL(file);
  if (header[18] === 2) {
    const wal = fs.statSync(`${file}-wal`, { throwIfNoEntry: false });
    if (!wal?.size) url.searchParams.set("immutable", "1");
    else if (!fs.existsSync(`${file}-shm`))
      throw new SkipError(
        m("CC Switch 上次没有正常退出，请先打开一次 CC Switch 再重试"),
      );
  }
  return new DatabaseSync(url, { readOnly: true, timeout: 1000 });
}

/** 读取全部配置（含明文密钥，只供主进程内部使用）。任何问题都写进 error，不抛出。 */
export function readCcSwitch(dir = ccSwitchDir()): CcSwitchData {
  const file = path.join(dir, "cc-switch.db");
  const data: CcSwitchData = {
    found: false,
    path: file,
    entries: [],
    skipped: [],
  };
  if (!fs.existsSync(file)) return data;
  data.found = true;
  let db: DatabaseSync | undefined;
  try {
    db = openReadOnly(file);
    const columns = new Set(
      db
        .prepare("PRAGMA table_info(providers)")
        .all()
        .map((column) => String(column.name)),
    );
    if (!["id", "app_type", "settings_config"].every((c) => columns.has(c))) {
      data.error = m("CC Switch 数据库的结构与预期不符，可能是版本不兼容");
      return data;
    }
    const wanted = [
      "id",
      "app_type",
      "name",
      "settings_config",
      "category",
      "meta",
      "is_current",
    ].filter((column) => columns.has(column));
    const rows = db
      .prepare(`SELECT ${wanted.join(", ")} FROM providers ORDER BY rowid`)
      .all() as Json[];
    for (const row of rows) {
      const app = text(row.app_type) || m("未知");
      const name = text(row.name) || String(row.id);
      try {
        data.entries.push(parseRow(row, app, name));
      } catch (error) {
        data.skipped.push({
          app,
          name,
          reason:
            error instanceof SkipError ? error.message : m("配置无法解析"),
        });
      }
    }
  } catch (error) {
    data.entries = [];
    data.skipped = [];
    data.error =
      error instanceof SkipError
        ? error.message
        : m("无法读取 CC Switch 数据库，文件可能已损坏或正被占用");
  } finally {
    db?.close();
  }
  return data;
}

function importedProvider(providers: ProviderListResult, key: string) {
  return providers.providers.find(
    (item) => item.origin?.source === "cc-switch" && item.origin.key === key,
  );
}

/** 给界面的扫描结果：逐字段取自契约，不含明文密钥。 */
export function scanResult(
  data: CcSwitchData,
  providers: ProviderListResult,
): ScanResult {
  return {
    found: data.found,
    path: data.path,
    candidates: data.entries.map(({ candidate }) => {
      const importedAs = importedProvider(providers, candidate.key)?.id;
      return { ...candidate, ...(importedAs ? { importedAs } : {}) };
    }),
    skipped: data.skipped,
    ...(data.error ? { error: data.error } : {}),
  };
}

/** 按 key 重新读库取一条配置。 */
export function findEntry(data: CcSwitchData, key: string): CcSwitchEntry {
  if (!data.found) throw new Error(m("没有找到 CC Switch 的数据库"));
  if (data.error) throw new Error(data.error);
  const entry = data.entries.find((item) => item.candidate.key === key);
  if (!entry)
    throw new Error(
      m("CC Switch 里已没有这个配置，或它不再可导入，请重新扫描"),
    );
  return entry;
}

/** 错误信息可能回显请求内容，交给界面前去掉密钥。 */
export function redactedError(error: unknown, secret: string): Error {
  const message = error instanceof Error ? error.message : String(error);
  return new Error(message.replaceAll(secret, m("[已隐藏]")));
}

/** 生成服务商 ID：cc-<名称或主机名>；已被占用时加由来源 key 算出的短后缀，结果可重复。 */
export function providerIdFor(
  candidate: Pick<CcSwitchCandidatePayload, "key" | "name" | "baseUrl">,
  taken: ReadonlySet<string>,
): string {
  const slug = (value: string) =>
    value
      .toLowerCase()
      .replace(/[^a-z0-9]+/gu, "-")
      .replace(/^-+|-+$/gu, "");
  const ascii = /^[\x20-\x7e]+$/u.test(candidate.name);
  const base =
    `cc-${(ascii && slug(candidate.name)) || slug(new URL(candidate.baseUrl).hostname) || "provider"}`
      .slice(0, 48)
      .replace(/-+$/u, "");
  if (!taken.has(base)) return base;
  const hash = createHash("sha256").update(candidate.key).digest("hex");
  for (const length of [6, 12])
    if (!taken.has(`${base}-${hash.slice(0, length)}`))
      return `${base}-${hash.slice(0, length)}`;
  throw new Error(m("无法生成不重名的服务商 ID，请先整理现有服务商"));
}

export type ImportDeps = {
  encryptionAvailable: () => boolean;
  providers: () => Promise<ProviderListResult>;
  addProvider: (
    custom: CustomProviderPayload,
    replace: boolean,
  ) => Promise<unknown>;
  removeProvider: (id: string) => Promise<unknown>;
  setSecret: (provider: string, secret: string) => Promise<void>;
};

async function importOne(
  entry: CcSwitchEntry,
  models: ProviderModelInputPayload[],
  deps: ImportDeps,
): Promise<{ provider: string; updated: boolean }> {
  const { candidate, secret } = entry;
  const list = await deps.providers();
  const existing = importedProvider(list, candidate.key);
  // 已有模型在前且原样保留，本次勾选的只补充新的。
  const merged = new Map<string, ProviderModelInputPayload>();
  for (const model of existing?.models ?? [])
    merged.set(model.id, catalogEntryToInput(model));
  for (const model of models) {
    const id = model.id.trim();
    if (id && !merged.has(id)) merged.set(id, { ...model, id });
  }
  if (merged.size === 0) throw new Error(m("请至少选择一个模型"));
  const id =
    existing?.id ??
    providerIdFor(
      candidate,
      new Set([...list.providers, ...list.presets].map((item) => item.id)),
    );
  await deps.addProvider(
    {
      id,
      label: existing?.label ?? candidate.name,
      baseUrl: candidate.baseUrl,
      api: candidate.api,
      models: [...merged.values()],
      origin: { source: "cc-switch", key: candidate.key },
    },
    Boolean(existing),
  );
  try {
    await deps.setSecret(id, secret);
  } catch (error) {
    const reason = redactedError(error, secret).message;
    if (existing)
      throw new Error(
        m("服务商已更新，但新密钥没有保存成功：{reason}", { reason }),
      );
    const removed = await deps.removeProvider(id).then(
      () => true,
      () => false,
    );
    throw new Error(
      removed
        ? m("密钥保存失败，已撤销导入：{reason}", { reason })
        : m("密钥保存失败，且未能撤销，请手动移除服务商 {id}：{reason}", {
            id,
            reason,
          }),
    );
  }
  return { provider: id, updated: Boolean(existing) };
}

/** 逐项导入；单项失败只影响自己。系统无法加密保存密钥时整体拒绝。 */
export async function importEntries(
  data: CcSwitchData,
  items: ImportItem[],
  deps: ImportDeps,
): Promise<{ results: ImportResult[] }> {
  if (!deps.encryptionAvailable())
    throw new Error(
      m("当前系统的安全存储不可用，无法加密保存密钥，未导入任何配置"),
    );
  const results: ImportResult[] = [];
  // 必须逐项进行：后一项的 ID 要避开前一项刚创建的服务商。
  for (const item of items) {
    let secret = "";
    try {
      const entry = findEntry(data, item.key);
      secret = entry.secret;
      const done = await importOne(entry, item.models, deps);
      results.push({ key: item.key, ok: true, ...done });
    } catch (error) {
      results.push({
        key: item.key,
        ok: false,
        message: (secret ? redactedError(error, secret) : (error as Error))
          .message,
      });
    }
  }
  return { results };
}
