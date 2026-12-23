// 真实模型测试统一使用的“测试渠道”（默认 claude-haiku-5-5，Anthropic Messages 协议的自定义服务商）。
// 仓库是公开的：渠道地址与密钥只从环境变量或本机文件读取，绝不写进代码、报告、日志或截图。
// 来源按序：
//   a. 环境变量 WORDHUB_TEST_BASE_URL + WORDHUB_TEST_API_KEY（可选 WORDHUB_TEST_MODEL、WORDHUB_TEST_API）；
//   b. 仓库根目录 .wordhub-test.local.json（已忽略），按主机名从本机 cc-switch 数据库取地址与密钥；
//   c. WORDHUB_TEST_CHANNEL=deepseek：显式使用旧通道 DEEPSEEK_API_KEY + deepseek-flash。
// 已配置却取不到密钥时直接报错，不会悄悄换到下一个来源。
// 渠道有每分钟请求数限制，真实模型脚本之间不要并行运行。
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "..",
  "..",
);
export const LOCAL_CONFIG = ".wordhub-test.local.json";
const CHANNEL_ID = "test-channel";
const DEFAULT_MODEL = "claude-haiku-5-5";
const DEFAULT_API = "anthropic-messages";
const APIS = ["anthropic-messages", "openai-completions", "openai-responses"];
const LEGACY = "deepseek";

/** 与 packages/runtime/src/models/providers.ts 的 envVarName 同一规则。 */
export const envNameFor = (providerId) =>
  `${providerId.toUpperCase().replaceAll("-", "_")}_API_KEY`;

/** WORDHUB_TEST_FULL_MODELS=1：不覆盖模型，沿用产品默认分配跑对照。 */
export const fullModels = () => process.env.WORDHUB_TEST_FULL_MODELS === "1";

/** CI 里未配置的 secret 是空字符串，按未设置处理。 */
const value = (text) => (typeof text === "string" ? text.trim() : "");

function buildChannel({ baseUrl, key, model, api }) {
  let url;
  try {
    url = new URL(baseUrl);
  } catch {
    /* 下面统一报错；不回显地址 */
  }
  if (!url || !["http:", "https:"].includes(url.protocol))
    throw new Error("测试渠道地址不是有效的 http(s) 地址");
  const protocol = value(api) || DEFAULT_API;
  if (!APIS.includes(protocol))
    throw new Error(`测试渠道协议无效，可用：${APIS.join("、")}`);
  return {
    id: CHANNEL_ID,
    label: "测试渠道",
    baseUrl: baseUrl.replace(/\/+$/u, ""),
    api: protocol,
    model: value(model) || DEFAULT_MODEL,
    key,
    envName: envNameFor(CHANNEL_ID),
  };
}

function fromEnvironment(env) {
  const baseUrl = value(env.WORDHUB_TEST_BASE_URL);
  const key = value(env.WORDHUB_TEST_API_KEY);
  if (!baseUrl && !key) return undefined;
  if (!baseUrl)
    throw new Error(
      "设置了 WORDHUB_TEST_API_KEY，但缺少 WORDHUB_TEST_BASE_URL",
    );
  if (!key)
    throw new Error(
      "设置了 WORDHUB_TEST_BASE_URL，但缺少 WORDHUB_TEST_API_KEY",
    );
  return buildChannel({
    baseUrl,
    key,
    model: env.WORDHUB_TEST_MODEL,
    api: env.WORDHUB_TEST_API,
  });
}

function readCcSwitch(file) {
  if (!fs.existsSync(file)) throw new Error("本机没有找到 cc-switch 数据库");
  let database;
  try {
    database = new DatabaseSync(file, { readOnly: true });
    return database
      .prepare(
        "SELECT settings_config, is_current FROM providers WHERE app_type = 'claude' ORDER BY is_current DESC",
      )
      .all();
  } catch {
    throw new Error("cc-switch 数据库无法读取（文件损坏或结构已变化）");
  } finally {
    database?.close();
  }
}

function fromLocalFile(file, ccSwitchDb) {
  if (!fs.existsSync(file)) return undefined;
  let config;
  try {
    config = JSON.parse(fs.readFileSync(file, "utf8"));
  } catch {
    throw new Error(`${LOCAL_CONFIG} 不是有效的 JSON`);
  }
  const host = value(config?.host).toLowerCase();
  if (config?.source !== "cc-switch" || !host)
    throw new Error(`${LOCAL_CONFIG} 需要 "source": "cc-switch" 和 "host"`);
  let matched = 0;
  for (const row of readCcSwitch(ccSwitchDb)) {
    let env;
    let url;
    try {
      env = JSON.parse(row.settings_config).env ?? {};
      url = new URL(value(env.ANTHROPIC_BASE_URL));
    } catch {
      continue; // 没有地址的条目（如官方登录）与本渠道无关
    }
    if (url.hostname !== host && url.host !== host) continue;
    matched += 1;
    const key = value(env.ANTHROPIC_AUTH_TOKEN) || value(env.ANTHROPIC_API_KEY);
    if (key)
      return buildChannel({
        baseUrl: value(env.ANTHROPIC_BASE_URL),
        key,
        model: config.model,
      });
  }
  throw new Error(
    matched
      ? `cc-switch 里匹配 ${LOCAL_CONFIG} 主机名的服务商没有密钥`
      : `cc-switch 里没有与 ${LOCAL_CONFIG} 主机名匹配的 Claude 服务商`,
  );
}

function fromLegacy(env) {
  const choice = value(env.WORDHUB_TEST_CHANNEL);
  if (!choice) return undefined;
  if (choice !== LEGACY)
    throw new Error(`WORDHUB_TEST_CHANNEL 只支持 ${LEGACY}`);
  const key = value(env.DEEPSEEK_API_KEY);
  if (!key)
    throw new Error(
      "WORDHUB_TEST_CHANNEL=deepseek 需要 DEEPSEEK_API_KEY，但它没有设置",
    );
  return {
    id: LEGACY,
    label: "DeepSeek",
    baseUrl: "https://api.deepseek.com",
    api: "openai-completions",
    model: "deepseek-flash",
    key,
    envName: envNameFor(LEGACY),
  };
}

/** 解析测试渠道；都没配置返回 undefined，配置了但不可用则抛错（信息里不含地址与密钥）。 */
export function resolveTestChannel({
  env = process.env,
  localFile = path.join(ROOT, LOCAL_CONFIG),
  ccSwitchDb = path.join(os.homedir(), ".cc-switch", "cc-switch.db"),
} = {}) {
  return (
    fromEnvironment(env) ??
    fromLocalFile(localFile, ccSwitchDb) ??
    fromLegacy(env)
  );
}

let active;
let guarded = false;
/** requireTestChannel 取到的渠道；没调用过时现场解析。 */
const currentChannel = () => active ?? resolveTestChannel();

/** 之后所有经 process.stdout / stderr 的输出都先脱敏，避免漏掉某处报错。 */
function guardOutput() {
  if (guarded) return;
  guarded = true;
  for (const stream of [process.stdout, process.stderr]) {
    const write = stream.write.bind(stream);
    stream.write = (chunk, ...rest) =>
      write(typeof chunk === "string" ? redact(chunk) : chunk, ...rest);
  }
  // Node 自己打印的未捕获异常不经过 stderr.write，单独脱敏；退出码与默认一致。
  process.on("uncaughtException", (error) => {
    fs.writeSync(2, `${redact(error?.stack ?? error)}\n`);
    process.exit(1);
  });
}

/** 取测试渠道。没有渠道：跳过（exit 0），WORDHUB_REQUIRE_LIVE=1 时失败（exit 2）；配置有误一律失败。 */
export function requireTestChannel(scriptName) {
  try {
    active = resolveTestChannel();
  } catch (error) {
    console.error(`失败：${scriptName}的测试渠道不可用：${error.message}`);
    process.exit(2);
  }
  if (!active) {
    const hint = `没有测试渠道（设置 WORDHUB_TEST_BASE_URL 与 WORDHUB_TEST_API_KEY，或创建 ${LOCAL_CONFIG}）`;
    if (process.env.WORDHUB_REQUIRE_LIVE === "1") {
      console.error(`失败：${scriptName}要求真实模型，但${hint}。`);
      process.exit(2);
    }
    console.log(`跳过：${scriptName}${hint}`);
    process.exit(0);
  }
  guardOutput();
  return active;
}

/** 测试渠道对应的 models.json 内容；不含密钥。 */
export function channelModelConfig(channel = currentChannel()) {
  return {
    schemaVersion: 1,
    defaults: fullModels()
      ? { provider: LEGACY, id: "deepseek-flash", reasoning: "low" }
      : { provider: channel.id, id: channel.model, reasoning: "low" },
    providers: [
      // 预设只记一条，模型清单由应用从 Pi 目录补全。
      {
        id: LEGACY,
        label: "DeepSeek",
        kind: "builtin",
        enabled: true,
        models: [],
      },
      {
        id: channel.id,
        label: channel.label,
        kind: channel.api === DEFAULT_API ? "custom" : "openai-compatible",
        enabled: true,
        baseUrl: channel.baseUrl,
        api: channel.api,
        models: [
          {
            id: channel.model,
            label: channel.model,
            contextWindow: 1_000_000,
            maxOutputTokens: 128_000,
            supportsReasoning: true,
            supportedReasoning: [
              "off",
              "low",
              "medium",
              "high",
              "xhigh",
              "max",
            ],
            pricing: {
              inputUsdPerMillion: 0.1,
              outputUsdPerMillion: 0.5,
              cacheReadUsdPerMillion: 0.01,
            },
            pricingSource: "catalog",
          },
        ],
      },
    ],
  };
}

/**
 * 启动 Electron 前调用：把测试渠道写进该用户数据目录的 models.json，返回要注入应用进程的环境变量。
 * 密钥只在返回值里，不落盘。旧通道用内置服务商，不需要写文件。
 */
export function prepareChannel(userDataDir, channel = currentChannel()) {
  if (!channel) throw new Error("没有测试渠道");
  if (channel.id !== LEGACY) {
    fs.mkdirSync(userDataDir, { recursive: true });
    fs.writeFileSync(
      path.join(userDataDir, "models.json"),
      JSON.stringify(channelModelConfig(channel), null, 2),
      "utf8",
    );
  }
  return { [channel.envName]: channel.key };
}

/**
 * 应用进程的基础环境：去掉测试渠道变量和环境里的 DeepSeek 密钥，
 * 这样漏配的角色会直接报“密钥未配置”，不会悄悄用到默认的付费模型。
 * WORDHUB_TEST_FULL_MODELS=1 要跑产品默认模型，因此保留 DeepSeek 密钥。
 */
export function cleanAppEnv(env = process.env) {
  return Object.fromEntries(
    Object.entries(env).filter(([name]) => {
      const upper = name.toUpperCase();
      if (upper === "ELECTRON_RUN_AS_NODE") return false;
      if (upper.startsWith("WORDHUB_TEST_")) return false;
      if (upper === envNameFor(CHANNEL_ID)) return false;
      if (/^(WORDHUB_)?DEEPSEEK_API_KEY$/u.test(upper)) return fullModels();
      return true;
    }),
  );
}

/** 替换 secret 的完整或被截断（至少 8 个字符的前缀）的出现，忽略大小写。 */
function mask(text, secret, label) {
  const lowerSecret = secret.toLowerCase();
  const head = lowerSecret.slice(0, 8);
  const lower = text.toLowerCase();
  let result = "";
  let from = 0;
  for (
    let at = lower.indexOf(head);
    at !== -1;
    at = lower.indexOf(head, from)
  ) {
    let end = at + head.length;
    while (
      end - at < lowerSecret.length &&
      end < lower.length &&
      lower[end] === lowerSecret[end - at]
    )
      end += 1;
    result += text.slice(from, at) + label;
    from = end;
  }
  return result + text.slice(from);
}

/** 抹掉密钥、完整地址和主机名。旧通道的地址是公开的官方地址，只抹密钥。 */
export function redact(text, channel) {
  let target = channel ?? active;
  if (!target)
    try {
      target = resolveTestChannel();
    } catch {
      /* 渠道不可用时没有可抹的内容 */
    }
  let result = String(text);
  if (!target) return result;
  result = mask(result, target.key, "[密钥]");
  if (target.id === LEGACY) return result;
  const { host, hostname } = new URL(target.baseUrl);
  result = result.replaceAll(target.baseUrl, "[测试渠道地址]");
  return mask(mask(result, host, "[测试渠道]"), hostname, "[测试渠道]");
}

/** 截图前检查页面文字与输入框；含渠道地址或密钥就不截图。 */
export async function safeScreenshot(page, options) {
  if (!page) return undefined;
  const text = await page.evaluate(() =>
    [
      document.body.innerText,
      ...[...document.querySelectorAll("input, textarea")].map((e) => e.value),
    ].join("\n"),
  );
  if (redact(text) !== text) {
    console.log("页面上有测试渠道的地址或密钥，跳过截图");
    return undefined;
  }
  return page.screenshot(options);
}

/** 实际用的模型是否为测试模型；接受 "模型ID"、"服务商/模型ID" 或 {provider, id | model}。 */
export function isTestModel(model, channel = currentChannel()) {
  if (!channel || !model) return false;
  if (typeof model === "string")
    return (
      model === channel.model || model === `${channel.id}/${channel.model}`
    );
  return (
    (model.id ?? model.model) === channel.model &&
    (model.provider === undefined || model.provider === channel.id)
  );
}
