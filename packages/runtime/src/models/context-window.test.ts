import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import http from "node:http";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ProjectService } from "../projects/service.js";
import { createRunExecutor } from "../runs/executor.js";
import type { ModelCatalogEntry, ModelConfig } from "../types.js";
import { detectContextWindow, parseContextWindow } from "./context-window.js";
import {
  buildCatalogModels,
  catalogMatch,
  createRuntimeModels,
  presetModels,
  registerCustomProviders,
} from "./providers.js";
import { parseRemoteModels } from "./remote.js";
import { ModelSettings } from "./settings.js";

const cleanups: Array<() => unknown> = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status });

describe("从报错解析上下文", () => {
  it.each([
    [
      "This model's maximum context length is 32768 tokens. However, you requested 100000009 tokens (9 in the messages, 100000000 in the completion).",
      32768,
    ],
    [
      "max_tokens=100000000 cannot be greater than max_model_len=max_total_tokens=32768",
      32768,
    ],
    [
      "'max_tokens' is too large: 100000000. This model's maximum context length is 32,768 tokens and your request has 9 input tokens (100000000 > 32768 - 9).",
      32768,
    ],
    ["exceeds the context window of 200000", 200000],
    ["exceeds the 200000-token context window", 200000],
    ["maximum context length is 1,048,576 tokens", 1048576],
    ["context window of 128K tokens", 128000],
    [
      "input length and `max_tokens` exceed context limit: 9 + 100000000 > 200000, decrease input length",
      200000,
    ],
    ["context_length_exceeded: 131072", 131072],
    [
      "message: Requested 100000009 tokens, maximum is 131072\ncode: context_length_exceeded",
      131072,
    ],
    ["上下文长度超出限制，最大 131072", 131072],
    ["模型上下文长度为131072，最大输出8192", 131072],
    [
      "This model supports at most 16384 completion tokens and a context length of 128000",
      128000,
    ],
  ])("%s", (message, expected) => {
    expect(parseContextWindow(message)).toBe(expected);
  });

  it.each([
    "max_tokens: 100000000 > 64000, which is the maximum allowed number of output tokens",
    "Range of max_tokens should be [1, 8192]",
    "max_tokens is too large: 100000000. This model supports at most 16384 completion tokens",
    "the valid range of max_tokens is [1, 393216]",
    "message: max_tokens 最大为 8192\ncode: context_length_exceeded",
    "context length exceeded: max_tokens should be at most 8192",
    "上下文长度超过限制，最大输出 8192",
    "`max_tokens` must be less than or equal to `8192`, the maximum value for `max_tokens` is less than the `context_window` for this model",
    "context window exceeded: at most 16384 completion tokens",
    "context length is 100000000",
    "context length is 512",
    "context length is 20000001",
    "unknown model vendor/ctx-128000",
    "",
  ])("不是上下文：%s", (message) => {
    expect(parseContextWindow(message)).toBeUndefined();
  });
});

describe("检测上下文", () => {
  const base = {
    baseUrl: "https://relay.example.com/v1",
    api: "openai-completions",
    model: "mystery-model",
  };

  it("接口给出就用接口的，不再发探测请求", async () => {
    const fetchImpl = vi.fn<typeof fetch>(async () =>
      json({ data: [{ id: "deepseek-v4-pro", context_length: 77777 }] }),
    );
    expect(
      await detectContextWindow({
        ...base,
        model: "deepseek-v4-pro",
        fetchImpl,
      }),
    ).toEqual({ contextWindow: 77777, source: "remote" });
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it("接口只列出模型或报错时用目录值，来源记为目录", async () => {
    const expected = {
      contextWindow: catalogMatch("deepseek-v4-pro")?.contextWindow,
      source: "catalog",
    };
    for (const reply of [
      () => json({ data: [{ id: "deepseek-v4-pro" }] }),
      () => json({}, 500),
    ]) {
      const fetchImpl = vi.fn<typeof fetch>(async () => reply());
      expect(
        await detectContextWindow({
          ...base,
          model: "deepseek-v4-pro",
          fetchImpl,
        }),
      ).toEqual(expected);
      expect(fetchImpl).toHaveBeenCalledTimes(1);
    }
  });

  it.each([
    ["openai-completions", "/v1/chat/completions", "max_tokens"],
    ["openai-responses", "/v1/responses", "max_output_tokens"],
    ["anthropic-messages", "/v1/messages", "max_tokens"],
  ])("%s 只探测一次并从报错读出上下文", async (api, suffix, field) => {
    const posts: Array<{ url: string; body: Record<string, unknown> }> = [];
    const result = await detectContextWindow({
      ...base,
      api,
      fetchImpl: async (url, init) => {
        if (init?.method !== "POST") return json({}, 401);
        posts.push({ url: String(url), body: JSON.parse(String(init.body)) });
        return json(
          { error: { message: "maximum context length is 65536 tokens" } },
          400,
        );
      },
    });
    expect(result).toEqual({ contextWindow: 65536, source: "probe" });
    expect(posts).toHaveLength(1);
    expect(posts[0]?.url.endsWith(suffix)).toBe(true);
    expect(posts[0]?.body[field]).toBe(100_000_000);
  });

  it("请求被接受、限流、超时都没有结果且不重试，原因里不含密钥", async () => {
    const apiKey = "relay_secret_abcdef";
    const cases: Array<[() => Response, string]> = [
      [() => json({ choices: [], context_length: 32768 }), "可手动填写"],
      [() => json({ error: `limit for ${apiKey}` }, 429), "HTTP 429"],
      [
        () => {
          throw new Error(`connect failed ${apiKey}`);
        },
        "无法连接服务商",
      ],
      [
        () => {
          throw new DOMException("超时", "TimeoutError");
        },
        "请求超时",
      ],
    ];
    for (const [reply, expected] of cases) {
      let posts = 0;
      const result = await detectContextWindow({
        ...base,
        apiKey,
        fetchImpl: async (_url, init) => {
          if (init?.method !== "POST") return json({}, 404);
          posts += 1;
          return reply();
        },
      });
      expect(posts).toBe(1);
      expect(result).not.toHaveProperty("contextWindow");
      expect(result.message).toContain(expected);
      expect(result.message).not.toContain(apiKey);
    }
  });

  it("接口列表单独记录上下文来源", () => {
    const [bare, priced, vllm] = parseRemoteModels([
      { id: "a-unknown" },
      { id: "deepseek-v4-pro", pricing: { prompt: "0.000001" } },
      { id: "vllm-model", max_model_len: 40960 },
    ]);
    expect(bare?.contextWindowSource).toBeUndefined();
    expect(priced).toMatchObject({
      source: "remote",
      contextWindowSource: "catalog",
    });
    expect(vllm).toMatchObject({
      contextWindow: 40960,
      contextWindowSource: "remote",
    });
  });
});

async function createSettings() {
  const root = await mkdtemp(path.join(os.tmpdir(), "wordhub-context-"));
  cleanups.push(() => rm(root, { recursive: true, force: true }));
  const projects = new ProjectService(path.join(root, "store"));
  await projects.init();
  cleanups.push(() => projects.close());
  const settings = new ModelSettings(
    projects,
    path.join(process.cwd(), "packages/novel/agents"),
  );
  const file = path.join(projects.storageRoot, "models.json");
  return {
    settings,
    file,
    saved: async () => JSON.parse(await readFile(file, "utf8")) as ModelConfig,
    /** 设置页看到的值，同时核对运行时的Pi模型与它一致。 */
    context: async (provider: string, model: string) => {
      const config = await settings.config();
      const entry = config.providers
        .find((item) => item.id === provider)
        ?.models.find((item) => item.id === model);
      const live = createRuntimeModels();
      registerCustomProviders(live, config);
      expect(live.getModel(provider, model)?.contextWindow).toBe(
        entry?.contextWindow,
      );
      return [entry?.contextWindow, entry?.contextWindowSource];
    },
  };
}

const gateway = {
  id: "my-gateway",
  label: "我的网关",
  baseUrl: "https://relay.example.com/v1",
  api: "openai-completions" as const,
  models: [{ id: "mystery" }, { id: "deepseek-v4-pro" }],
};

describe("上下文来源与修改", () => {
  const catalogValue = catalogMatch("deepseek-v4-pro")!.contextWindow;

  it("保存时记录来源：填写、目录、默认", () => {
    const sources = buildCatalogModels([
      { id: "a", contextWindow: 1000 },
      { id: "b", contextWindow: 1000, contextWindowSource: "probe" },
      { id: "deepseek-v4-pro" },
      { id: "mystery" },
    ]).map((item) => [item.contextWindow, item.contextWindowSource]);
    expect(sources).toEqual([
      [1000, "user"],
      [1000, "probe"],
      [catalogValue, "catalog"],
      [128000, "default"],
    ]);
    expect(() =>
      buildCatalogModels([
        { id: "a", contextWindow: 1, contextWindowSource: "x" as "user" },
      ]),
    ).toThrow("来源无效");
  });

  it("旧配置读取时推断来源，不改写文件", async () => {
    const { settings, file, saved } = await createSettings();
    await settings.addCustom({
      ...gateway,
      models: [
        { id: "deepseek-v4-pro" },
        { id: "mystery" },
        { id: "mine", contextWindow: 32000 },
        { id: "vendor/deepseek-v4-pro", contextWindow: 128000 },
      ],
    });
    const config = await saved();
    for (const provider of config.providers)
      for (const model of provider.models) delete model.contextWindowSource;
    const old = JSON.stringify(config);
    await writeFile(file, old, "utf8");
    const models = (await settings.config()).providers.find(
      (item) => item.id === "my-gateway",
    )?.models;
    expect(models?.map((item) => item.contextWindowSource)).toEqual([
      "catalog",
      "default",
      "user",
      "user",
    ]);
    expect(await readFile(file, "utf8")).toBe(old);
  });

  it("自定义服务商：改值、停用启用、改地址重存后保留，null 恢复自动", async () => {
    const { settings, context } = await createSettings();
    await settings.addCustom(gateway);
    await settings.setModelContext({
      provider: "my-gateway",
      model: "mystery",
      contextWindow: 65536,
      source: "probe",
    });
    await settings.setModelContext({
      provider: "my-gateway",
      model: "deepseek-v4-pro",
      contextWindow: 50000,
    });
    await settings.setEnabled("my-gateway", false);
    await settings.setEnabled("my-gateway", true);
    await settings.updateProvider({
      id: "my-gateway",
      visibleModels: ["mystery"],
      pinnedModels: ["mystery"],
    });
    const listed = (await settings.providerList()).find(
      (item) => item.id === "my-gateway",
    )!;
    await settings.addCustom(
      {
        ...gateway,
        baseUrl: "https://relay.example.com/v2",
        models: listed.models.map((item: ModelCatalogEntry) => ({
          id: item.id,
          contextWindow: item.contextWindow,
          contextWindowSource: item.contextWindowSource,
        })),
      },
      true,
    );
    expect(await context("my-gateway", "mystery")).toEqual([65536, "probe"]);
    expect(await context("my-gateway", "deepseek-v4-pro")).toEqual([
      50000,
      "user",
    ]);
    for (const model of ["mystery", "deepseek-v4-pro"])
      await settings.setModelContext({
        provider: "my-gateway",
        model,
        contextWindow: null,
      });
    expect(await context("my-gateway", "mystery")).toEqual([128000, "default"]);
    expect(await context("my-gateway", "deepseek-v4-pro")).toEqual([
      catalogValue,
      "catalog",
    ]);
  });

  it("预设服务商：自带模型存覆盖值，追加模型改条目，各种保存都不丢", async () => {
    const { settings, context, saved } = await createSettings();
    const own = presetModels("openai")[0]!;
    await settings.addPreset("openai");
    expect(await context("openai", own.id)).toEqual([
      own.contextWindow,
      "catalog",
    ]);
    await settings.setModelContext({
      provider: "openai",
      model: own.id,
      contextWindow: 77000,
    });
    await settings.updateProvider({
      id: "openai",
      extraModels: [{ id: "extra-1" }],
    });
    await settings.setModelContext({
      provider: "openai",
      model: "extra-1",
      contextWindow: 88000,
    });
    await settings.updateProvider({
      id: "openai",
      baseUrl: "https://relay.example.com/v1",
    });
    await settings.updateProvider({ id: "openai", pinnedModels: [own.id] });
    await settings.updateProvider({ id: "openai", visibleModels: [own.id] });
    await settings.setEnabled("openai", false);
    await settings.setEnabled("openai", true);
    expect(await context("openai", own.id)).toEqual([77000, "user"]);
    expect(await context("openai", "extra-1")).toEqual([88000, "user"]);
    const entry = async () =>
      (await saved()).providers.find((item) => item.id === "openai");
    expect((await entry())?.models).toEqual([]);
    expect((await entry())?.contextOverrides).toEqual({
      [own.id]: { value: 77000, source: "user" },
    });

    for (const model of [own.id, "extra-1"])
      await settings.setModelContext({
        provider: "openai",
        model,
        contextWindow: null,
      });
    expect(await context("openai", own.id)).toEqual([
      own.contextWindow,
      "catalog",
    ]);
    expect(await context("openai", "extra-1")).toEqual([128000, "default"]);
    expect(await entry()).not.toHaveProperty("contextOverrides");
  });

  it("清除唯一的覆盖后，运行中的预设恢复目录值", async () => {
    const { settings } = await createSettings();
    const live = createRuntimeModels();
    const own = live.getModel("deepseek", "deepseek-v4-pro")!.contextWindow;
    for (const [contextWindow, expected] of [
      [99000, 99000],
      [null, own],
    ] as const) {
      await settings.setModelContext({
        provider: "deepseek",
        model: "deepseek-v4-pro",
        contextWindow,
      });
      registerCustomProviders(live, await settings.config());
      expect(live.getModel("deepseek", "deepseek-v4-pro")?.contextWindow).toBe(
        expected,
      );
    }
  });

  it("拒绝无效数值与不存在的模型；同时保存互不覆盖", async () => {
    const { settings, context } = await createSettings();
    await settings.addCustom(gateway);
    const set = (model: string, contextWindow: number, provider = gateway.id) =>
      settings.setModelContext({ provider, model, contextWindow });
    for (const value of [0, -1, 1.5, Number.NaN, 100_000_001])
      await expect(set("mystery", value)).rejects.toThrow("上下文长度必须是");
    await expect(set("nope", 1000)).rejects.toThrow("没有这个模型");
    await expect(set("nope", 1000, "deepseek")).rejects.toThrow("没有这个模型");
    await expect(set("mystery", 1000, "nope")).rejects.toThrow(
      "没有这个服务商",
    );
    await Promise.all([
      set("mystery", 40000),
      set("deepseek-v4-pro", 50000),
      settings.updateProvider({ id: gateway.id, pinnedModels: ["mystery"] }),
    ]);
    expect(await context(gateway.id, "mystery")).toEqual([40000, "user"]);
    expect(await context(gateway.id, "deepseek-v4-pro")).toEqual([
      50000,
      "user",
    ]);
  });
});

it("后台进程：已保存的服务商只传ID与模型即可检测并保存，密钥不外泄", async () => {
  const key = "relay_secret_abcdef";
  const seen: string[] = [];
  const server = http.createServer((request, response) => {
    seen.push(`${request.method} ${request.url}`);
    expect(request.headers.authorization).toBe(`Bearer ${key}`);
    const listing = request.method === "GET";
    response.writeHead(listing ? 200 : 400, {
      "content-type": "application/json",
    });
    response.end(
      JSON.stringify(
        listing
          ? { data: [{ id: "mystery" }] }
          : { error: { message: `${key}: context window of 65,536 tokens` } },
      ),
    );
  });
  await new Promise<void>((resolve) =>
    server.listen(0, "127.0.0.1", () => resolve()),
  );
  cleanups.push(
    () => new Promise<void>((resolve) => server.close(() => resolve())),
  );
  const root = await mkdtemp(path.join(os.tmpdir(), "wordhub-context-"));
  cleanups.push(() => rm(root, { recursive: true, force: true }));
  const messages: Array<Record<string, unknown>> = [];
  const executor = createRunExecutor({
    storageRoot: path.join(root, "store"),
    workspaceRoot: process.cwd(),
    post: (message) => messages.push(message),
  });
  cleanups.push(() => executor.close());
  await executor.ready;
  const call = async (request: Record<string, unknown> & { type: string }) => {
    const requestId = `r${messages.length}`;
    await executor.handle({ ...request, requestId } as Parameters<
      typeof executor.handle
    >[0]);
    return messages.find((message) => message.requestId === requestId);
  };
  const baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`;
  await executor.handle({
    type: "credentials.sync",
    keys: { "my-gateway": key, openai: key },
  });
  await call({ type: "settings.addProvider", custom: { ...gateway, baseUrl } });
  await call({ type: "settings.addProvider", preset: "openai" });
  await call({ type: "settings.updateProvider", id: "openai", baseUrl });

  expect(
    await call({
      type: "settings.detectContextWindow",
      provider: "my-gateway",
      model: "mystery",
    }),
  ).toMatchObject({ result: { contextWindow: 65536, source: "probe" } });
  expect(seen).toEqual(["GET /v1/models", "POST /v1/chat/completions"]);
  expect(
    await call({
      type: "settings.detectContextWindow",
      provider: "openai",
      model: "mystery",
    }),
  ).toMatchObject({ result: { contextWindow: 65536 } });
  expect(
    await call({
      type: "settings.setModelContext",
      provider: "my-gateway",
      model: "mystery",
      contextWindow: 65536,
      source: "probe",
    }),
  ).toMatchObject({ result: { saved: true } });
  expect(
    await call({ type: "settings.detectContextWindow", model: "mystery" }),
  ).toMatchObject({ ok: false });
  expect(JSON.stringify(messages)).not.toContain(key);
});
