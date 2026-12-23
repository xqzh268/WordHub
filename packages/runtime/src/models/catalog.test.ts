import { mkdtemp, readFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { builtinProviders } from "@earendil-works/pi-ai/providers/all";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ProjectService } from "../projects/service.js";
import type { ProviderConfig } from "../types.js";
import {
  buildCatalogModels,
  catalogMatch,
  createRuntimeModels,
  customConfig,
  customPiProvider,
  presetConfig,
  registerCustomProviders,
} from "./providers.js";
import { ModelSettings } from "./settings.js";

const native = (provider: string, id: string) => {
  const model = builtinProviders()
    .find((item) => item.id === provider)
    ?.getModels()
    .find((item) => item.id === id);
  if (!model) throw new Error(`目录缺少 ${provider}/${id}`);
  return model;
};
const relay = {
  id: "relay",
  label: "中转",
  baseUrl: "https://relay.example.com/v1",
  api: "anthropic-messages" as const,
};
const runtimeModel = (config: ProviderConfig) =>
  customPiProvider(config).getModels()[0]!;

describe("自定义服务商继承目录元数据", () => {
  it("Anthropic协议只继承安全的compat字段、档位映射与完整价格", () => {
    const source = native("anthropic", "claude-haiku-5-5");
    const model = runtimeModel(
      customConfig({
        ...relay,
        models: [{ id: "claude-haiku-5-5", reasoning: true }],
      }),
    );
    expect(model.compat).toEqual({
      forceAdaptiveThinking: true,
      supportsTemperature: false,
    });
    expect(model.thinkingLevelMap).toEqual(source.thinkingLevelMap);
    expect(source.cost.cacheWrite).toBeGreaterThan(0);
    expect(source.cost.tiers?.length).toBeGreaterThan(0);
    expect(model.cost).toEqual(source.cost);
  });

  it("用户填写的价格不动", () => {
    const model = runtimeModel(
      customConfig({
        ...relay,
        models: [{ id: "claude-haiku-5-5", inputUsdPerMillion: 9 }],
      }),
    );
    expect(model.cost).toEqual({
      input: 9,
      output: 0,
      cacheRead: 0,
      cacheWrite: 0,
    });
  });

  it("OpenAI协议不继承接口相关的compat；未收录的模型不带元数据", () => {
    const [known, unknown] = customPiProvider(
      customConfig({
        ...relay,
        api: "openai-completions",
        models: [
          { id: "deepseek-flash", reasoning: true },
          { id: "mystery", reasoning: true },
        ],
      }),
    ).getModels();
    expect(known?.compat).toBeUndefined();
    expect(known?.thinkingLevelMap).toEqual(
      native("deepseek", "deepseek-flash").thinkingLevelMap,
    );
    expect(unknown?.compat).toBeUndefined();
    expect(unknown?.thinkingLevelMap).toBeUndefined();
  });

  it("预设追加的模型同样继承", () => {
    const models = createRuntimeModels();
    const config = (id: string): ProviderConfig => ({
      id: "anthropic",
      label: "Anthropic",
      kind: "builtin",
      enabled: true,
      models: [],
      extraModels: buildCatalogModels([{ id, reasoning: true }], {
        api: "anthropic-messages",
        provider: "anthropic",
      }),
    });
    registerCustomProviders(models, {
      schemaVersion: 1,
      defaults: { provider: "anthropic", id: "x", reasoning: "off" },
      providers: [config("vendor/claude-haiku-5-5")],
    });
    const model = models.getModel("anthropic", "vendor/claude-haiku-5-5");
    expect(model?.compat).toMatchObject({ forceAdaptiveThinking: true });
    expect(model?.cost.cacheWrite).toBeGreaterThan(0);
  });

  it("anthropic协议的地址去掉结尾的 /v1，配置保留原值", () => {
    const config = customConfig({ ...relay, models: [{ id: "m" }] });
    expect(config.baseUrl).toBe("https://relay.example.com/v1");
    expect(runtimeModel(config).baseUrl).toBe("https://relay.example.com");
    expect(runtimeModel({ ...config, api: "openai-completions" }).baseUrl).toBe(
      "https://relay.example.com/v1",
    );
  });

  it("预设的Anthropic服务商改用以 /v1 结尾的代理地址时同样去掉", () => {
    const models = createRuntimeModels();
    registerCustomProviders(models, {
      schemaVersion: 1,
      defaults: { provider: "anthropic", id: "x", reasoning: "off" },
      providers: [
        {
          ...presetConfig("anthropic"),
          baseUrl: "https://relay.example.com/v1",
        },
      ],
    });
    expect(models.getModel("anthropic", "claude-haiku-5-5")?.baseUrl).toBe(
      "https://relay.example.com",
    );
  });
});

describe("目录匹配与思考档位", () => {
  it("优先原厂条目，没有原厂时退回第一个同名模型", () => {
    const cost = native("deepseek", "deepseek-v4-pro").cost;
    expect(catalogMatch("vendor/deepseek-v4-pro")?.pricing).toEqual({
      inputUsdPerMillion: cost.input,
      outputUsdPerMillion: cost.output,
      cacheReadUsdPerMillion: cost.cacheRead,
    });
    // 原厂目录没有 gpt-5，仍能匹配到转售条目
    expect(catalogMatch("gpt-5")).toBeDefined();
  });

  it("没有说明是否支持思考时以目录为准，认不出的模型按不支持处理", () => {
    const [known, unknown, off] = buildCatalogModels([
      { id: "claude-haiku-5-5" },
      { id: "somebody-model" },
      { id: "claude-opus-5-5", reasoning: false },
    ]);
    expect(known).toMatchObject({ supportsReasoning: true });
    expect(known?.supportedReasoning).toContain("high");
    expect(unknown).toMatchObject({ supportsReasoning: false });
    expect(off).toMatchObject({ supportsReasoning: false });
  });

  it("档位以目录为准，手填取交集，交集为空用目录档位", () => {
    const levels = (
      id: string,
      reasoningLevels?: Array<"off" | "minimal" | "high">,
    ) =>
      buildCatalogModels([{ id, reasoning: true, reasoningLevels }])[0]
        ?.supportedReasoning;
    const opus = ["low", "medium", "high", "xhigh", "max"];
    expect(levels("claude-opus-5-6")).toEqual(opus);
    expect(levels("claude-opus-5-6", ["off", "high"])).toEqual(["high"]);
    expect(levels("claude-opus-5-6", ["off", "minimal"])).toEqual(opus);
    expect(levels("claude-haiku-5-5", ["high"])).toEqual(["off", "high"]);
    expect(levels("mystery", ["minimal"])).toEqual(["off", "minimal"]);
    expect(levels("mystery")).toEqual([
      "off",
      "minimal",
      "low",
      "medium",
      "high",
    ]);
  });
});

describe("服务商配置", () => {
  let root: string;
  let projects: ProjectService;
  let settings: ModelSettings;
  beforeEach(async () => {
    root = await mkdtemp(path.join(os.tmpdir(), "wordhub-catalog-"));
    projects = new ProjectService(path.join(root, "store"));
    await projects.init();
    settings = new ModelSettings(
      projects,
      path.join(process.cwd(), "packages/novel/agents"),
    );
  });
  afterEach(async () => {
    projects.close();
    await rm(root, { recursive: true, force: true });
  });

  it("旧配置里价格未知的模型读取时补上目录数据，文件不变", async () => {
    const file = path.join(projects.storageRoot, "models.json");
    const entry = (id: string, pricingSource: "unknown" | "user") => ({
      id,
      label: id,
      contextWindow: 128000,
      supportsReasoning: true,
      supportedReasoning: ["off", "minimal", "low", "medium", "high"],
      pricing: {
        inputUsdPerMillion: 0,
        outputUsdPerMillion: 0,
        cacheReadUsdPerMillion: 0,
      },
      pricingSource,
    });
    await projects.saveJson(file, {
      schemaVersion: 1,
      defaults: {
        provider: "deepseek",
        id: "deepseek-flash",
        reasoning: "low",
      },
      providers: [
        {
          ...relay,
          kind: "custom",
          enabled: true,
          models: [
            entry("claude-opus-5-6", "unknown"),
            entry("claude-haiku-5-5", "user"),
            entry("mystery", "unknown"),
          ],
        },
      ],
    });
    const before = await readFile(file, "utf8");
    const models = (await settings.config()).providers.find(
      (item) => item.id === "relay",
    )?.models;
    expect(models?.[0]).toMatchObject({
      pricingSource: "catalog",
      supportedReasoning: ["low", "medium", "high", "xhigh", "max"],
      pricing: {
        inputUsdPerMillion: native("anthropic", "claude-opus-5-6").cost.input,
      },
    });
    expect(models?.[1]?.pricingSource).toBe("user");
    expect(models?.[1]?.pricing.inputUsdPerMillion).toBe(0);
    expect(models?.[2]?.pricingSource).toBe("unknown");
    expect(await readFile(file, "utf8")).toBe(before);

    // Agent 早先保存了如今不可用的“关闭思考”，应就近换档而不是无法运行
    await projects.saveJson(
      path.join(projects.storageRoot, "agent-models.json"),
      {
        writer: { provider: "relay", id: "claude-opus-5-6", reasoning: "off" },
      },
    );
    expect((await settings.resolve({ agentId: "writer" })).ref.reasoning).toBe(
      "low",
    );
  });

  it("origin 随新增保存，编辑未传时保留，传入时更新", async () => {
    const custom = { ...relay, models: [{ id: "m" }] };
    const origin = async () =>
      (await settings.providerList()).find((item) => item.id === "relay")
        ?.origin;
    await settings.addCustom({
      ...custom,
      origin: { source: "cc-switch", key: "claude:1" },
    });
    expect(await origin()).toEqual({ source: "cc-switch", key: "claude:1" });
    await settings.addCustom({ ...custom, label: "改名" }, true);
    expect(await origin()).toEqual({ source: "cc-switch", key: "claude:1" });
    await settings.addCustom(
      { ...custom, origin: { source: "cc-switch", key: "claude:2" } },
      true,
    );
    expect(await origin()).toEqual({ source: "cc-switch", key: "claude:2" });
  });
});
