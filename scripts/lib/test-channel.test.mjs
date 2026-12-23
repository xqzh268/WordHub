import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import Ajv2020 from "ajv/dist/2020.js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  channelModelConfig,
  cleanAppEnv,
  isTestModel,
  prepareChannel,
  redact,
  resolveTestChannel,
  safeScreenshot,
} from "./test-channel.mjs";

const URL_ = "https://relay.example.com";
const KEY = "fake-key-0123456789abcdef";
let tmp;
beforeEach(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), "wordhub-channel-"));
  vi.stubEnv("WORDHUB_TEST_FULL_MODELS", "");
});
afterEach(async () => {
  vi.unstubAllEnvs();
  await fs.promises.rm(tmp, { recursive: true, force: true });
});

/** 默认指向不存在的本地文件，避免测试读到本机真实配置。 */
const resolve = (env = {}, extra = {}) =>
  resolveTestChannel({
    env,
    localFile: path.join(tmp, "none.json"),
    ccSwitchDb: path.join(tmp, "none.db"),
    ...extra,
  });
const viaEnv = (extra = {}) =>
  resolve({ WORDHUB_TEST_BASE_URL: URL_, WORDHUB_TEST_API_KEY: KEY, ...extra });

function local(rows, config = {}) {
  const localFile = path.join(tmp, "local.json");
  const ccSwitchDb = path.join(tmp, "cc-switch.db");
  fs.writeFileSync(
    localFile,
    JSON.stringify({
      source: "cc-switch",
      host: "relay.example.com",
      model: "claude-haiku-5-5",
      ...config,
    }),
  );
  if (rows) {
    const db = new DatabaseSync(ccSwitchDb);
    db.exec(
      "CREATE TABLE providers (id TEXT, app_type TEXT, settings_config TEXT, is_current BOOLEAN)",
    );
    const insert = db.prepare("INSERT INTO providers VALUES (?, ?, ?, ?)");
    rows.forEach(({ app = "claude", env, current = 0, raw }, i) => {
      insert.run(`p${i}`, app, raw ?? JSON.stringify({ env }), current);
    });
    db.close();
  }
  return { localFile, ccSwitchDb };
}

describe("resolveTestChannel", () => {
  it("环境变量：去掉末尾斜杠，默认模型与协议", () => {
    expect(viaEnv({ WORDHUB_TEST_BASE_URL: `${URL_}/` })).toEqual({
      id: "test-channel",
      label: "测试渠道",
      baseUrl: URL_,
      api: "anthropic-messages",
      model: "claude-haiku-5-5",
      key: KEY,
      envName: "TEST_CHANNEL_API_KEY",
    });
    expect(
      viaEnv({
        WORDHUB_TEST_MODEL: "other",
        WORDHUB_TEST_API: "openai-completions",
      }),
    ).toMatchObject({ model: "other", api: "openai-completions" });
  });

  it("环境变量优先于本地文件和旧通道", () => {
    const files = local([
      { env: { ANTHROPIC_BASE_URL: URL_, ANTHROPIC_AUTH_TOKEN: "from-db" } },
    ]);
    const env = {
      WORDHUB_TEST_BASE_URL: URL_,
      WORDHUB_TEST_API_KEY: KEY,
      WORDHUB_TEST_CHANNEL: "deepseek",
      DEEPSEEK_API_KEY: "ds-key",
    };
    expect(resolve(env, files).key).toBe(KEY);
  });

  it("只设了一半、地址无效或协议无效时报错，且不回显值", () => {
    expect(() => resolve({ WORDHUB_TEST_API_KEY: KEY })).toThrow(
      "缺少 WORDHUB_TEST_BASE_URL",
    );
    expect(() => resolve({ WORDHUB_TEST_BASE_URL: URL_ })).toThrow(
      "缺少 WORDHUB_TEST_API_KEY",
    );
    let message = "";
    try {
      viaEnv({ WORDHUB_TEST_BASE_URL: "relay.example.com" });
    } catch (error) {
      message = error.message;
    }
    expect(message).toContain("不是有效的");
    expect(message).not.toContain("relay.example.com");
    expect(() => viaEnv({ WORDHUB_TEST_API: "x" })).toThrow("协议无效");
  });

  it("cc-switch：按主机名匹配，多条时优先当前使用的", () => {
    const files = local([
      { raw: "不是 JSON" },
      { env: {} },
      {
        env: {
          ANTHROPIC_BASE_URL: "https://other.example.com",
          ANTHROPIC_AUTH_TOKEN: "other",
        },
        current: 1,
      },
      { env: { ANTHROPIC_BASE_URL: URL_, ANTHROPIC_AUTH_TOKEN: "old" } },
      { env: { ANTHROPIC_BASE_URL: URL_, ANTHROPIC_API_KEY: KEY }, current: 1 },
      {
        app: "codex",
        env: { ANTHROPIC_BASE_URL: URL_, ANTHROPIC_API_KEY: "codex" },
        current: 1,
      },
    ]);
    expect(resolve({}, files)).toMatchObject({ key: KEY, baseUrl: URL_ });
    // 数据库已关闭，Windows 上才能删除
    expect(() => fs.unlinkSync(files.ccSwitchDb)).not.toThrow();
  });

  it("cc-switch 配置了但取不到时说明原因，不退回旧通道", () => {
    const legacy = { WORDHUB_TEST_CHANNEL: "deepseek", DEEPSEEK_API_KEY: "d" };
    expect(() => resolve(legacy, local(null))).toThrow("没有找到 cc-switch");
    expect(() => resolve(legacy, local([]))).toThrow("没有与");
  });

  it("cc-switch 条目没有密钥、本地文件格式不对、数据库损坏时报错", () => {
    expect(() =>
      resolve({}, local([{ env: { ANTHROPIC_BASE_URL: URL_ } }])),
    ).toThrow("没有密钥");
    const files = local(null, { source: "别的" });
    expect(() => resolve({}, files)).toThrow("cc-switch");
    fs.writeFileSync(files.localFile, "{");
    expect(() => resolve({}, files)).toThrow("不是有效的 JSON");
    const broken = local(null);
    fs.writeFileSync(broken.ccSwitchDb, "x".repeat(4096));
    expect(() => resolve({}, broken)).toThrow("无法读取");
  });

  it("旧通道须显式指定；空字符串的 secrets 视为未设置", () => {
    expect(resolve({ DEEPSEEK_API_KEY: "ds-key" })).toBeUndefined();
    expect(
      resolve({
        WORDHUB_TEST_BASE_URL: "",
        WORDHUB_TEST_API_KEY: "",
        WORDHUB_TEST_CHANNEL: "deepseek",
        DEEPSEEK_API_KEY: "ds-key",
      }),
    ).toMatchObject({
      id: "deepseek",
      model: "deepseek-flash",
      envName: "DEEPSEEK_API_KEY",
      key: "ds-key",
    });
    expect(() => resolve({ WORDHUB_TEST_CHANNEL: "deepseek" })).toThrow(
      "需要 DEEPSEEK_API_KEY",
    );
    expect(() => resolve({ WORDHUB_TEST_CHANNEL: "其他" })).toThrow("只支持");
    expect(resolve()).toBeUndefined();
  });
});

describe("requireTestChannel", () => {
  const run = (env) => {
    const module = new URL("./test-channel.mjs", import.meta.url).href;
    const base = Object.fromEntries(
      Object.entries(process.env).filter(
        ([name]) => !/^(WORDHUB_|DEEPSEEK_)/iu.test(name),
      ),
    );
    return spawnSync(
      process.execPath,
      [
        "--input-type=module",
        "-e",
        `const c = await import(${JSON.stringify(module)});
         const channel = c.requireTestChannel("示例");
         console.log("地址 " + channel.baseUrl + " 密钥 " + channel.key);
         console.error("错误 " + channel.key);
         if (process.env.THROW) throw new Error("连接 " + channel.baseUrl);`,
      ],
      { env: { ...base, ...env }, encoding: "utf8" },
    );
  };

  it("取到渠道后，控制台输出自动脱敏", () => {
    const result = run({
      WORDHUB_TEST_BASE_URL: URL_,
      WORDHUB_TEST_API_KEY: KEY,
    });
    expect(result.status).toBe(0);
    expect(result.stdout).toContain("地址 [测试渠道地址] 密钥 [密钥]");
    expect(result.stdout + result.stderr).not.toContain(KEY);
  });

  it("未捕获的异常同样脱敏，并以 1 退出", () => {
    const result = run({
      WORDHUB_TEST_BASE_URL: URL_,
      WORDHUB_TEST_API_KEY: KEY,
      THROW: "1",
    });
    expect(result.status).toBe(1);
    expect(result.stderr).toContain("连接 [测试渠道地址]");
    expect(result.stderr).not.toContain("relay.example.com");
  });

  it("配置有误时以 2 退出并说明原因", () => {
    const result = run({ WORDHUB_TEST_BASE_URL: URL_ });
    expect(result.status).toBe(2);
    expect(result.stderr).toContain("失败：示例");
    expect(result.stderr).toContain("缺少 WORDHUB_TEST_API_KEY");
  });
});

describe("prepareChannel", () => {
  it("写出通过 schema 的 models.json，密钥只在返回值里", () => {
    const userData = path.join(tmp, "应用数据");
    expect(prepareChannel(userData, viaEnv())).toEqual({
      TEST_CHANNEL_API_KEY: KEY,
    });
    const text = fs.readFileSync(path.join(userData, "models.json"), "utf8");
    expect(text).not.toContain(KEY);
    const schema = JSON.parse(
      fs.readFileSync(
        new URL("../../schemas/model-config.schema.json", import.meta.url),
        "utf8",
      ),
    );
    const validate = new Ajv2020({
      strict: false,
      validateFormats: false,
    }).compile(schema);
    const config = JSON.parse(text);
    expect(validate(config), JSON.stringify(validate.errors)).toBe(true);
    expect(config.defaults.provider).toBe("test-channel");
    expect(config.providers.map((p) => [p.id, p.kind])).toEqual([
      ["deepseek", "builtin"],
      ["test-channel", "custom"],
    ]);
  });

  it("旧通道不写文件，只返回 DEEPSEEK_API_KEY", () => {
    const channel = resolve({
      WORDHUB_TEST_CHANNEL: "deepseek",
      DEEPSEEK_API_KEY: "ds-key",
    });
    const userData = path.join(tmp, "appdata");
    expect(prepareChannel(userData, channel)).toEqual({
      DEEPSEEK_API_KEY: "ds-key",
    });
    expect(fs.existsSync(userData)).toBe(false);
  });

  it("跑产品默认模型时，全局默认仍是 DeepSeek", () => {
    vi.stubEnv("WORDHUB_TEST_FULL_MODELS", "1");
    expect(channelModelConfig(viaEnv()).defaults.provider).toBe("deepseek");
  });
});

describe("脱敏与断言辅助", () => {
  it("redact 抹掉密钥、完整地址、主机名和被截断的密钥", () => {
    const channel = viaEnv();
    const text = `请求 ${URL_}/v1/messages 失败：getaddrinfo RELAY.example.com，密钥 ${KEY}，截断 ${KEY.slice(0, 12)}`;
    const result = redact(text, channel);
    expect(result).toContain("[测试渠道地址]/v1/messages");
    expect(result.toLowerCase()).not.toContain("relay.example");
    expect(result).not.toContain(KEY.slice(0, 12));
    expect(redact("普通文字", channel)).toBe("普通文字");
  });

  it("safeScreenshot 遇到含渠道信息的页面不截图", async () => {
    vi.stubEnv("WORDHUB_TEST_BASE_URL", URL_);
    vi.stubEnv("WORDHUB_TEST_API_KEY", KEY);
    const page = (text) => ({
      evaluate: async () => text,
      screenshot: vi.fn(async () => "图"),
    });
    const leaking = page(`连接失败 ${URL_}`);
    await safeScreenshot(leaking, {});
    expect(leaking.screenshot).not.toHaveBeenCalled();
    expect(await safeScreenshot(page("正常"), {})).toBe("图");
  });

  it("isTestModel 只认测试渠道的模型", () => {
    const channel = viaEnv();
    for (const model of [
      "claude-haiku-5-5",
      "test-channel/claude-haiku-5-5",
      { provider: "test-channel", id: "claude-haiku-5-5" },
      { model: "claude-haiku-5-5" },
    ])
      expect(isTestModel(model, channel)).toBe(true);
    for (const model of [
      "deepseek-flash",
      "claude-haiku-5-5-other",
      { provider: "deepseek", id: "claude-haiku-5-5" },
      undefined,
      "",
    ])
      expect(isTestModel(model, channel)).toBe(false);
  });

  it("cleanAppEnv 去掉测试变量与 DeepSeek 密钥，跑默认模型时保留后者", () => {
    const env = {
      PATH: "p",
      ELECTRON_RUN_AS_NODE: "1",
      WORDHUB_TEST_API_KEY: KEY,
      TEST_CHANNEL_API_KEY: KEY,
      DEEPSEEK_API_KEY: "d",
      WORDHUB_DEEPSEEK_API_KEY: "d",
    };
    expect(cleanAppEnv(env)).toEqual({ PATH: "p" });
    vi.stubEnv("WORDHUB_TEST_FULL_MODELS", "1");
    expect(cleanAppEnv(env)).toEqual({
      PATH: "p",
      DEEPSEEK_API_KEY: "d",
      WORDHUB_DEEPSEEK_API_KEY: "d",
    });
  });
});
