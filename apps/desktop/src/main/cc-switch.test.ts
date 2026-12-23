import fs from "node:fs";
import { rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { CommandResults } from "@wordhub/contracts";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  type ImportDeps,
  importEntries,
  providerIdFor,
  readCcSwitch,
  scanResult,
} from "./cc-switch.js";

type Providers = CommandResults["settings.providers"];
type Provider = Providers["providers"][number];
type Row = {
  id: string;
  app: string;
  name?: string;
  config: unknown;
  category?: string;
  meta?: unknown;
  current?: boolean;
};

const SECRET = "sk-fake-secret-0000-ABCD";
let dir = "";

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "wordhub-ccs-test-"));
});
afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

const raw = (value: unknown) =>
  typeof value === "string" ? value : JSON.stringify(value);

function createDb(rows: Row[], pragma = "") {
  const db = new DatabaseSync(path.join(dir, "cc-switch.db"));
  db.exec(
    `${pragma}CREATE TABLE providers (id TEXT, app_type TEXT, name TEXT, settings_config TEXT, category TEXT, meta TEXT, is_current BOOLEAN, PRIMARY KEY (id, app_type))`,
  );
  const insert = db.prepare("INSERT INTO providers VALUES (?,?,?,?,?,?,?)");
  for (const row of rows)
    insert.run(
      row.id,
      row.app,
      row.name ?? row.id,
      raw(row.config),
      row.category ?? null,
      raw(row.meta ?? {}),
      row.current ? 1 : 0,
    );
  db.close();
}

const claude = (env: Record<string, string> = {}) => ({
  env: {
    ANTHROPIC_BASE_URL: "https://relay.example.com",
    ANTHROPIC_AUTH_TOKEN: SECRET,
    ANTHROPIC_MODEL: "claude-a",
    ...env,
  },
});
const codexToml = (extra = "", name = "relay") =>
  `model = "gpt-main"\nmodel_provider = "${name}"\n[model_providers.relay]\nbase_url = "https://codex.example.com/v1/"\n${extra}`;

const scanOne = (row: Row) => {
  createDb([row]);
  const data = readCcSwitch(dir);
  return {
    entry: data.entries[0],
    candidate: data.entries[0]?.candidate,
    reason: data.skipped[0]?.reason,
  };
};

describe("读取 CC Switch 配置", () => {
  it("数据库不存在时 found 为 false", () => {
    expect(readCcSwitch(dir)).toMatchObject({ found: false, entries: [] });
  });

  it("claude 与 claude-desktop：默认 Anthropic 协议，去掉末尾 /v1，模型去重并去掉 [1m]", () => {
    for (const app of ["claude", "claude-desktop"]) {
      fs.rmSync(path.join(dir, "cc-switch.db"), { force: true });
      const { entry } = scanOne({
        id: "a",
        app,
        name: "中转",
        current: true,
        config: claude({
          ANTHROPIC_BASE_URL: "https://relay.example.com/api/v1/",
          ANTHROPIC_DEFAULT_OPUS_MODEL: "claude-b[1m]",
          ANTHROPIC_DEFAULT_SONNET_MODEL: "claude-a",
        }),
      });
      expect(entry).toEqual({
        secret: SECRET,
        candidate: {
          key: `${app}:a`,
          app,
          name: "中转",
          baseUrl: "https://relay.example.com/api",
          api: "anthropic-messages",
          models: ["claude-a", "claude-b"],
          keyTail: "ABCD",
          current: true,
          insecure: false,
        },
      });
    }
  });

  it.each([
    ["anthropic", "anthropic-messages", "https://relay.example.com"],
    ["openai_chat", "openai-completions", "https://relay.example.com/v1"],
    ["openai_responses", "openai-responses", "https://relay.example.com/v1"],
  ])("claude 的 meta.apiFormat=%s 决定协议", (apiFormat, api, baseUrl) => {
    const { candidate } = scanOne({
      id: "a",
      app: "claude",
      meta: { apiFormat },
      config: claude({ ANTHROPIC_BASE_URL: "https://relay.example.com/v1/" }),
    });
    expect(candidate).toMatchObject({ api, baseUrl });
  });

  it.each([
    ["https://relay.example.com/", "https://relay.example.com/v1"],
    ["https://relay.example.com/api/v4", "https://relay.example.com/api/v4"],
  ])(
    "claude 类配置转 OpenAI 协议时，只有域名的地址补上 /v1：%s",
    (raw, baseUrl) => {
      const { candidate } = scanOne({
        id: "a",
        app: "claude",
        meta: { apiFormat: "openai_chat" },
        config: claude({ ANTHROPIC_BASE_URL: raw }),
      });
      expect(candidate).toMatchObject({ baseUrl });
    },
  );

  it("claude 只有 API key 时用官方地址；没有密钥或只有 OAuth 令牌时跳过", () => {
    createDb([
      {
        id: "key",
        app: "claude",
        config: { env: { ANTHROPIC_API_KEY: SECRET } },
      },
      { id: "login", app: "claude", category: "official", config: { env: {} } },
      {
        id: "oauth",
        app: "claude",
        config: { env: { ANTHROPIC_AUTH_TOKEN: "sk-ant-oat-fake-000000" } },
      },
      {
        id: "token",
        app: "claude",
        config: { env: { ANTHROPIC_AUTH_TOKEN: SECRET } },
      },
      {
        id: "nokey",
        app: "claude",
        config: { env: { ANTHROPIC_BASE_URL: "https://x.example.com" } },
      },
    ]);
    const data = readCcSwitch(dir);
    expect(data.entries.map((e) => e.candidate.baseUrl)).toEqual([
      "https://api.anthropic.com",
    ]);
    expect(data.skipped.map((item) => [item.name, item.reason])).toEqual([
      ["login", "使用官方账号登录，没有可导入的 API 密钥"],
      ["oauth", "使用官方账号登录，没有可导入的 API 密钥"],
      ["token", "没有填写接口地址"],
      ["nokey", "没有填写 API 密钥"],
    ]);
  });

  it.each([
    ["", "openai-responses"],
    ['wire_api = "responses"', "openai-responses"],
    ['wire_api = "chat"', "openai-completions"],
  ])("codex 的 %s 对应 %s", (wire, api) => {
    const { candidate } = scanOne({
      id: "c",
      app: "codex",
      config: {
        auth: { OPENAI_API_KEY: SECRET },
        config: codexToml(wire),
        modelCatalog: { models: [{ model: "gpt-main" }, { model: "gpt-2" }] },
      },
    });
    expect(candidate).toMatchObject({
      api,
      baseUrl: "https://codex.example.com/v1",
      models: ["gpt-main", "gpt-2"],
    });
  });

  it("codex：TOML 里的密钥、官方地址、OAuth 跳过、缺少地址", () => {
    createDb([
      {
        id: "bearer",
        app: "codex",
        config: {
          auth: {},
          config: codexToml(`experimental_bearer_token = "${SECRET}"`),
        },
      },
      {
        id: "openai",
        app: "codex",
        config: { auth: { OPENAI_API_KEY: SECRET }, config: "" },
      },
      {
        id: "oauth",
        app: "codex",
        config: {
          auth: {
            auth_mode: "chatgpt",
            OPENAI_API_KEY: null,
            tokens: { access_token: "fake-oauth-token" },
          },
          config: "",
        },
      },
      {
        id: "nourl",
        app: "codex",
        config: {
          auth: { OPENAI_API_KEY: SECRET },
          config: codexToml("", "missing"),
        },
      },
      {
        id: "badtoml",
        app: "codex",
        config: {
          auth: { OPENAI_API_KEY: SECRET },
          config: `token = "${SECRET}`,
        },
      },
    ]);
    const data = readCcSwitch(dir);
    expect(data.entries.map((e) => [e.candidate.baseUrl, e.secret])).toEqual([
      ["https://codex.example.com/v1", SECRET],
      ["https://api.openai.com/v1", SECRET],
    ]);
    expect(data.skipped.map((item) => item.reason)).toEqual([
      "使用官方账号登录，没有可导入的 API 密钥",
      "没有填写接口地址",
      "配置内容不是有效的 TOML",
    ]);
    expect(JSON.stringify(data.skipped)).not.toMatch(/fake/u);
  });

  it("dsh：两种地址写法；不支持的协议跳过", () => {
    const options = { apiKey: SECRET };
    createDb([
      {
        id: "top",
        app: "dsh",
        config: {
          api: "openai-completions",
          baseURL: "https://dsh.example.com/v1",
          options,
          models: { m1: { id: "m1" }, m2: {} },
        },
      },
      {
        id: "nested",
        app: "dsh",
        config: {
          api: "anthropic-messages",
          options: { ...options, baseURL: "https://dsh.example.com/v1" },
        },
      },
      {
        id: "bad",
        app: "dsh",
        config: { api: "google", baseURL: "https://x.example.com", options },
      },
    ]);
    const data = readCcSwitch(dir);
    expect(
      data.entries.map(({ candidate: c }) => [c.api, c.baseUrl, c.models]),
    ).toEqual([
      ["openai-completions", "https://dsh.example.com/v1", ["m1", "m2"]],
      ["anthropic-messages", "https://dsh.example.com", []],
    ]);
    expect(data.skipped[0]?.reason).toBe("暂不支持该接口格式");
  });

  it.each([
    ["responses", "openai-responses"],
    ["chat", "openai-completions"],
  ])("grokbuild 的 api_backend=%s", (backend, api) => {
    const { candidate } = scanOne({
      id: "g",
      app: "grokbuild",
      config: {
        config: `[model."my grok"]\nmodel = "grok-x"\nbase_url = "https://grok.example.com/v1"\napi_key = "${SECRET}"\napi_backend = "${backend}"`,
      },
    });
    expect(candidate).toMatchObject({
      api,
      models: ["grok-x"],
      baseUrl: "https://grok.example.com/v1",
    });
  });

  it("gemini 等类型、坏 JSON、非 http 地址、带凭据的地址各自跳过，不影响其他条目", () => {
    createDb([
      { id: "gemini", app: "gemini", config: {} },
      { id: "json", app: "claude", config: `{"env": "${SECRET}` },
      {
        id: "ftp",
        app: "claude",
        config: claude({ ANTHROPIC_BASE_URL: "ftp://x.example.com" }),
      },
      {
        id: "userinfo",
        app: "claude",
        config: claude({ ANTHROPIC_BASE_URL: "https://u:p@x.example.com" }),
      },
      {
        id: "inpath",
        app: "claude",
        config: claude({
          ANTHROPIC_BASE_URL: `https://x.example.com/${SECRET}`,
        }),
      },
      { id: "good", app: "claude", config: claude() },
    ]);
    const data = readCcSwitch(dir);
    expect(data.entries.map((e) => e.candidate.key)).toEqual(["claude:good"]);
    expect(data.skipped.map((item) => item.reason)).toEqual([
      "暂不支持该类型",
      "配置内容不是有效的 JSON",
      "接口地址不是 http(s) 地址",
      "接口地址里带有账号或参数，无法导入",
      "接口地址里带有密钥，无法导入",
    ]);
    expect(JSON.stringify(data.skipped)).not.toContain(SECRET);
  });

  it.each([
    ["http://relay.example.com", true],
    ["http://192.168.1.2:8080", true],
    ["https://relay.example.com", false],
    ["http://localhost:8080", false],
    ["http://127.8.9.1", false],
    ["http://[::1]:8080", false],
    ["http://127.0.0.1.example.com", true],
  ])("%s 的 insecure 为 %s", (url, insecure) => {
    const { candidate } = scanOne({
      id: "a",
      app: "claude",
      config: claude({ ANTHROPIC_BASE_URL: url }),
    });
    expect(candidate?.insecure).toBe(insecure);
  });

  it("短密钥不显示末四位", () => {
    const { candidate } = scanOne({
      id: "a",
      app: "claude",
      config: claude({ ANTHROPIC_AUTH_TOKEN: "short-key" }),
    });
    expect(candidate?.keyTail).toBe("");
  });

  it("缺少可选列仍可读取；缺少必要列、缺表或文件损坏时给出 error", () => {
    const file = path.join(dir, "cc-switch.db");
    let db = new DatabaseSync(file);
    db.exec("CREATE TABLE providers (id, app_type, settings_config)");
    db.prepare("INSERT INTO providers VALUES (?,?,?)").run(
      "a",
      "claude",
      raw(claude()),
    );
    db.close();
    expect(readCcSwitch(dir).entries[0]?.candidate).toMatchObject({
      name: "a",
      current: false,
    });
    db = new DatabaseSync(file);
    db.exec("ALTER TABLE providers DROP COLUMN settings_config");
    db.close();
    expect(readCcSwitch(dir).error).toContain("结构与预期不符");
    db = new DatabaseSync(file);
    db.exec("DROP TABLE providers");
    db.close();
    expect(readCcSwitch(dir).error).toContain("结构与预期不符");
    fs.writeFileSync(file, "不是数据库".repeat(200));
    expect(readCcSwitch(dir)).toMatchObject({ found: true, entries: [] });
    expect(readCcSwitch(dir).error).toContain("无法读取");
  });

  it("WAL 模式的库读取后不在目录里留下任何文件，内容不变", () => {
    createDb(
      [{ id: "a", app: "claude", config: claude() }],
      "PRAGMA journal_mode=WAL;",
    );
    const file = path.join(dir, "cc-switch.db");
    const before = fs.readFileSync(file);
    expect(readCcSwitch(dir).entries).toHaveLength(1);
    expect(fs.readdirSync(dir)).toEqual(["cc-switch.db"]);
    expect(fs.readFileSync(file).equals(before)).toBe(true);
  });

  it("CC Switch 正在运行时能读到尚在 WAL 里的最新内容", () => {
    createDb([], "PRAGMA journal_mode=WAL;");
    const writer = new DatabaseSync(path.join(dir, "cc-switch.db"));
    try {
      writer
        .prepare("INSERT INTO providers VALUES (?,?,?,?,?,?,?)")
        .run("new", "claude", "new", raw(claude()), null, "{}", 1);
      expect(readCcSwitch(dir).entries[0]?.candidate.key).toBe("claude:new");
    } finally {
      writer.close();
    }
  });
});

describe("服务商 ID", () => {
  const base = { key: "claude:1", baseUrl: "https://api.relay.example.com" };
  it("名称转小写连字符，非 ASCII 名称用主机名", () => {
    const none = new Set<string>();
    expect(providerIdFor({ ...base, name: "My Relay (EU)" }, none)).toBe(
      "cc-my-relay-eu",
    );
    expect(providerIdFor({ ...base, name: "我的中转" }, none)).toBe(
      "cc-api-relay-example-com",
    );
    expect(providerIdFor({ ...base, name: "x".repeat(200) }, none)).toMatch(
      /^[a-z][a-z0-9-]{1,63}$/u,
    );
  });
  it("重名时加稳定的短后缀，不同来源后缀不同", () => {
    const taken = new Set(["cc-relay"]);
    const first = providerIdFor({ ...base, name: "Relay" }, taken);
    expect(first).toMatch(/^cc-relay-[0-9a-f]{6}$/u);
    expect(providerIdFor({ ...base, name: "Relay" }, taken)).toBe(first);
    expect(
      providerIdFor({ ...base, key: "codex:1", name: "Relay" }, taken),
    ).not.toBe(first);
  });
});

describe("导入", () => {
  /** 用内存里的列表代替后台进程与密钥库。 */
  function fakeDeps(over: Partial<ImportDeps> = {}) {
    const state = {
      list: { presets: [], providers: [] } as unknown as Providers,
      secrets: {} as Record<string, string>,
      saved: [] as Array<Parameters<ImportDeps["addProvider"]>>,
    };
    const deps: ImportDeps = {
      encryptionAvailable: () => true,
      providers: async () => state.list,
      addProvider: async (custom, replace) => {
        state.saved.push([custom, replace]);
        const provider = {
          ...custom,
          models: custom.models.map((model) => ({
            contextWindow: 1000,
            supportsReasoning: Boolean(model.reasoning),
            supportedReasoning: model.reasoningLevels,
            pricing: {
              inputUsdPerMillion: model.inputUsdPerMillion ?? 0,
              outputUsdPerMillion: model.outputUsdPerMillion ?? 0,
              cacheReadUsdPerMillion: 0,
            },
            pricingSource:
              model.inputUsdPerMillion === undefined ? "unknown" : "user",
            ...model,
            label: model.label ?? model.id,
          })),
        } as unknown as Provider;
        state.list.providers = [
          ...state.list.providers.filter((item) => item.id !== custom.id),
          provider,
        ];
      },
      removeProvider: async (id) => {
        state.list.providers = state.list.providers.filter(
          (item) => item.id !== id,
        );
      },
      setSecret: async (id, secret) => {
        state.secrets[id] = secret;
      },
      ...over,
    };
    return { state, deps };
  }

  it("新建后再次导入为更新：沿用原服务商，保留现有模型参数，只补新模型", async () => {
    createDb([
      { id: "1", app: "claude", name: "Relay", config: claude() },
      {
        id: "2",
        app: "codex",
        name: "Relay",
        config: {
          auth: { OPENAI_API_KEY: SECRET },
          config: codexToml(),
        },
      },
    ]);
    const { state, deps } = fakeDeps();
    const first = await importEntries(
      readCcSwitch(dir),
      [
        {
          key: "claude:1",
          models: [{ id: "m1", contextWindow: 4242, inputUsdPerMillion: 3 }],
        },
        { key: "codex:2", models: [{ id: "gpt-main" }] },
        { key: "claude:gone", models: [{ id: "x" }] },
      ],
      deps,
    );
    expect(first.results.map((r) => [r.ok, r.updated])).toEqual([
      [true, false],
      [true, false],
      [false, undefined],
    ]);
    expect(first.results[0]?.provider).toBe("cc-relay");
    expect(first.results[1]?.provider).toMatch(/^cc-relay-[0-9a-f]{6}$/u);
    expect(state.secrets["cc-relay"]).toBe(SECRET);

    const scanned = scanResult(readCcSwitch(dir), state.list);
    expect(scanned.candidates[0]?.importedAs).toBe("cc-relay");
    expect(JSON.stringify([scanned, first])).not.toContain(SECRET);

    fs.rmSync(path.join(dir, "cc-switch.db"));
    createDb([
      {
        id: "1",
        app: "claude",
        name: "改名了",
        config: claude({
          ANTHROPIC_BASE_URL: "https://new.example.com",
          ANTHROPIC_AUTH_TOKEN: "sk-fake-rotated-0000",
        }),
      },
    ]);
    const again = await importEntries(
      readCcSwitch(dir),
      [
        {
          key: "claude:1",
          models: [{ id: "m1", contextWindow: 9 }, { id: "m2" }],
        },
      ],
      deps,
    );
    expect(again.results).toEqual([
      { key: "claude:1", ok: true, provider: "cc-relay", updated: true },
    ]);
    const [custom, replace] = state.saved.at(-1)!;
    expect(replace).toBe(true);
    expect(custom).toMatchObject({
      label: "Relay",
      baseUrl: "https://new.example.com",
      origin: { source: "cc-switch", key: "claude:1" },
    });
    expect(custom.models.map((m) => m.id)).toEqual(["m1", "m2"]);
    expect(custom.models[0]).toMatchObject({
      contextWindow: 4242,
      inputUsdPerMillion: 3,
    });
    expect(state.secrets["cc-relay"]).toBe("sk-fake-rotated-0000");

    // 不带模型的更新（详情页的“从 CC Switch 更新”）保持模型不变。
    await importEntries(
      readCcSwitch(dir),
      [{ key: "claude:1", models: [] }],
      deps,
    );
    expect(state.saved.at(-1)![0].models.map((m) => m.id)).toEqual([
      "m1",
      "m2",
    ]);
  });

  it("加密不可用时整体拒绝；新建时没有模型则失败", async () => {
    createDb([{ id: "1", app: "claude", config: claude() }]);
    const { state, deps } = fakeDeps();
    const items = [{ key: "claude:1", models: [] }];
    await expect(
      importEntries(readCcSwitch(dir), items, {
        ...deps,
        encryptionAvailable: () => false,
      }),
    ).rejects.toThrow("安全存储不可用");
    const { results } = await importEntries(readCcSwitch(dir), items, deps);
    expect(results[0]?.message).toBe("请至少选择一个模型");
    expect(state.saved).toEqual([]);
  });

  it("密钥保存失败时撤销新建的服务商，错误信息不含密钥", async () => {
    createDb([{ id: "1", app: "claude", name: "R", config: claude() }]);
    const { state, deps } = fakeDeps({
      setSecret: async (_id, secret) => {
        throw new Error(`写入 ${secret} 失败`);
      },
    });
    const { results } = await importEntries(
      readCcSwitch(dir),
      [{ key: "claude:1", models: [{ id: "m" }] }],
      deps,
    );
    expect(results[0]).toMatchObject({ ok: false });
    expect(results[0]?.message).toContain("已撤销导入");
    expect(results[0]?.message).not.toContain(SECRET);
    expect(state.list.providers).toEqual([]);
  });
});
