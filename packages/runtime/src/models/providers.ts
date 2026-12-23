import {
  createProvider,
  envApiKeyAuth,
  getSupportedThinkingLevels,
  type Api,
  type CreateModelsOptions,
  type Model,
  type MutableModels,
  type Provider,
} from "@earendil-works/pi-ai";
import { anthropicMessagesApi } from "@earendil-works/pi-ai/api/anthropic-messages.lazy";
import { openAICompletionsApi } from "@earendil-works/pi-ai/api/openai-completions.lazy";
import { openAIResponsesApi } from "@earendil-works/pi-ai/api/openai-responses.lazy";
import {
  builtinModels,
  builtinProviders,
} from "@earendil-works/pi-ai/providers/all";
import type {
  CustomProviderApi,
  ModelCatalogEntry,
  ModelConfig,
  ProviderConfig,
  ReasoningLevel,
} from "../types.js";

/** 需要云账号、OAuth或额外端点的Provider，不作为“填密钥即用”的预设。 */
const EXCLUDED_PRESETS = new Set([
  "amazon-bedrock",
  "azure-openai-responses",
  "cloudflare-ai-gateway",
  "cloudflare-workers-ai",
  "github-copilot",
  "google-vertex",
  "openai-codex",
  "radius",
]);

const WRAPPED_BUILTIN = Symbol("wordhub.wrappedBuiltin");

export type ProviderPreset = {
  id: string;
  label: string;
  baseUrl?: string;
  api?: string;
  modelCount: number;
};

export type CustomProviderInput = {
  id: string;
  label: string;
  baseUrl: string;
  api: CustomProviderApi;
  models: Array<{
    id: string;
    label?: string;
    contextWindow?: number;
    maxOutputTokens?: number;
    reasoning?: boolean;
    /** 是否支持图片输入；不填时沿用Pi目录同名模型的能力，匹配不到则为未知。 */
    supportsImages?: boolean;
    /** 支持的思考档位；不填时沿用Pi目录同名模型的档位，匹配不到则为off到high。 */
    reasoningLevels?: ReasoningLevel[];
    /** 美元/百万token；三项都不填时尝试按模型ID匹配Pi目录，匹配不到则标为价格未知。 */
    inputUsdPerMillion?: number;
    outputUsdPerMillion?: number;
    cacheReadUsdPerMillion?: number;
  }>;
};

const API_FACTORIES = {
  "openai-completions": openAICompletionsApi,
  "openai-responses": openAIResponsesApi,
  "anthropic-messages": anthropicMessagesApi,
} as const;

export const PROVIDER_ID = /^[a-z][a-z0-9-]{1,63}$/u;

function presetProviders(): Provider[] {
  return builtinProviders().filter(
    (provider) =>
      !EXCLUDED_PRESETS.has(provider.id) &&
      provider.auth.apiKey &&
      provider.getModels().length > 0,
  );
}

/** 返回Pi内置预设的默认协议（优先 openai-completions，否则取首模型协议）。 */
export function defaultApiForPreset(id: string): Api | undefined {
  const provider = builtinProviders().find((item) => item.id === id);
  if (!provider) return undefined;
  const models = provider.getModels();
  return (
    models.find((model) => model.api === "openai-completions")?.api ??
    models[0]?.api
  );
}

/** 返回Pi内置预设的官方Base URL。 */
export function defaultBaseUrlForPreset(id: string): string | undefined {
  return builtinProviders().find((item) => item.id === id)?.baseUrl;
}

/** Pi内置目录中可直接使用的Provider预设。 */
export function listPresets(): ProviderPreset[] {
  return presetProviders()
    .map((provider) => {
      const models = provider.getModels();
      const api =
        models.find((model) => model.api === "openai-completions")?.api ??
        models[0]?.api;
      return {
        id: provider.id,
        label: provider.name,
        baseUrl: provider.baseUrl,
        api,
        modelCount: models.length,
      };
    })
    .sort((a, b) => a.label.localeCompare(b.label));
}

export function catalogEntry(model: Model<Api>): ModelCatalogEntry {
  return {
    id: model.id,
    label: model.name,
    contextWindow: model.contextWindow,
    maxOutputTokens: model.maxTokens,
    supportsReasoning: model.reasoning,
    supportedReasoning: getSupportedThinkingLevels(model) as ReasoningLevel[],
    supportsImages: model.input.includes("image"),
    pricing: {
      inputUsdPerMillion: model.cost.input,
      outputUsdPerMillion: model.cost.output,
      cacheReadUsdPerMillion: model.cost.cacheRead,
    },
  };
}

/** 模型清单直接取自Pi目录，随Pi升级更新，不写入models.json。 */
export function presetModels(id: string): ModelCatalogEntry[] {
  const provider = builtinProviders().find((item) => item.id === id);
  return provider ? provider.getModels().map(catalogEntry) : [];
}

export function presetConfig(id: string): ProviderConfig {
  const provider = presetProviders().find((item) => item.id === id);
  if (!provider) throw new Error(`没有这个预设：${id}`);
  return {
    id: provider.id,
    label: provider.name,
    kind: "builtin",
    enabled: true,
    baseUrl: provider.baseUrl,
    models: [],
  };
}

/** 按模型ID在Pi内置目录里找同名模型（网关常转发官方模型），用其价格和能力作参考。 */
export function catalogMatch(id: string): ModelCatalogEntry | undefined {
  const bare = id.includes("/") ? id.slice(id.lastIndexOf("/") + 1) : id;
  for (const provider of builtinProviders())
    for (const model of provider.getModels())
      if (model.id === id || model.id === bare) return catalogEntry(model);
  return undefined;
}

export const REASONING_LEVELS: ReasoningLevel[] = [
  "off",
  "minimal",
  "low",
  "medium",
  "high",
  "xhigh",
  "max",
];
const DEFAULT_REASONING: ReasoningLevel[] = [
  "off",
  "minimal",
  "low",
  "medium",
  "high",
];

const finiteNonNegative = (value: number | undefined, name: string) => {
  if (value === undefined) return undefined;
  if (!Number.isFinite(value) || value < 0)
    throw new Error(`${name}必须是不小于0的数字`);
  return value;
};

/** 将模型输入清单校验并补全为目录条目（自定义服务商与预设追加模型共用）。 */
export function buildCatalogModels(
  models: CustomProviderInput["models"],
): ModelCatalogEntry[] {
  const seen = new Set<string>();
  return models.map((model) => {
    const id = model.id.trim();
    if (!id) throw new Error("模型ID不能为空");
    if (seen.has(id)) throw new Error(`模型ID重复：${id}`);
    seen.add(id);
    const reasoning = model.reasoning ?? false;
    if (
      model.reasoningLevels?.some((level) => !REASONING_LEVELS.includes(level))
    )
      throw new Error(`${id}的思考档位无效`);
    const input = finiteNonNegative(
      model.inputUsdPerMillion,
      `${id}的输入价格`,
    );
    const output = finiteNonNegative(
      model.outputUsdPerMillion,
      `${id}的输出价格`,
    );
    const cacheRead = finiteNonNegative(
      model.cacheReadUsdPerMillion,
      `${id}的缓存价格`,
    );
    const found =
      input === undefined && output === undefined && cacheRead === undefined
        ? catalogMatch(id)
        : undefined;
    const pricingSource: ModelCatalogEntry["pricingSource"] = found
      ? "catalog"
      : input !== undefined || output !== undefined || cacheRead !== undefined
        ? "user"
        : "unknown";
    const matched = found ?? catalogMatch(id);
    const contextWindow =
      model.contextWindow ?? matched?.contextWindow ?? 128000;
    const maxOutputTokens =
      model.maxOutputTokens ?? matched?.maxOutputTokens ?? 8192;
    if (!Number.isInteger(maxOutputTokens) || maxOutputTokens < 1)
      throw new Error(`${id}的最大输出必须是正整数`);
    const levels: ReasoningLevel[] = !reasoning
      ? ["off"]
      : model.reasoningLevels?.length
        ? REASONING_LEVELS.filter(
            (level) =>
              level === "off" || model.reasoningLevels?.includes(level),
          )
        : matched?.supportsReasoning && matched.supportedReasoning?.length
          ? matched.supportedReasoning
          : DEFAULT_REASONING;
    if (!Number.isInteger(contextWindow) || contextWindow < 1)
      throw new Error(`${id}的上下文长度必须是正整数`);
    return {
      id,
      label: model.label?.trim() || id,
      contextWindow,
      maxOutputTokens,
      supportsReasoning: reasoning,
      supportedReasoning: levels,
      supportsImages: model.supportsImages ?? matched?.supportsImages,
      pricing: found?.pricing ?? {
        inputUsdPerMillion: input ?? 0,
        outputUsdPerMillion: output ?? 0,
        cacheReadUsdPerMillion: cacheRead ?? 0,
      },
      pricingSource,
    };
  });
}

/** 校验并返回规范化的 http(s) Base URL（移除末尾斜杠）。 */
export function normalizeHttpBaseUrl(rawUrl: string): string {
  try {
    const url = new URL(rawUrl.trim());
    if (url.protocol !== "https:" && url.protocol !== "http:")
      throw new Error();
  } catch {
    throw new Error("Base URL必须是有效的http(s)地址");
  }
  return rawUrl.trim().replace(/\/+$/u, "");
}

/** 构造自定义Provider的配置并校验输入。 */
export function customConfig(input: CustomProviderInput): ProviderConfig {
  if (!PROVIDER_ID.test(input.id))
    throw new Error("Provider ID需以小写字母开头，只含小写字母、数字和连字符");
  if (builtinProviders().some((item) => item.id === input.id))
    throw new Error(`ID ${input.id} 与内置Provider重名，请换一个`);
  if (!(input.api in API_FACTORIES)) throw new Error("不支持的接口协议");
  const baseUrl = normalizeHttpBaseUrl(input.baseUrl);
  if (input.models.length === 0) throw new Error("至少需要添加一个模型");
  return {
    id: input.id,
    label: input.label.trim() || input.id,
    kind: input.api === "anthropic-messages" ? "custom" : "openai-compatible",
    enabled: true,
    baseUrl,
    api: input.api,
    models: buildCatalogModels(input.models),
  };
}

export function envVarName(providerId: string): string {
  return `${providerId.toUpperCase().replaceAll("-", "_")}_API_KEY`;
}

/** 把用户定义的Provider配置转成Pi Provider（Pi自身models.json自定义Provider同走createProvider）。 */
const inputForModel = (
  supportsImages: boolean | undefined,
  fallback: ("text" | "image")[] = ["text"],
): ("text" | "image")[] =>
  supportsImages === true
    ? ["text", "image"]
    : supportsImages === false
      ? ["text"]
      : fallback;

export function customPiProvider(config: ProviderConfig): Provider {
  if (!config.api || !config.baseUrl)
    throw new Error(`自定义Provider ${config.id} 缺少api或baseUrl`);
  const api = config.api;
  const baseUrl = config.baseUrl;
  return createProvider({
    id: config.id,
    name: config.label,
    baseUrl,
    auth: {
      apiKey: envApiKeyAuth(`${config.label} API key`, [envVarName(config.id)]),
    },
    models: config.models.map((entry) => ({
      id: entry.id,
      name: entry.label,
      api,
      provider: config.id,
      baseUrl,
      input: inputForModel(entry.supportsImages),
      reasoning: entry.supportsReasoning,
      cost: {
        input: entry.pricing.inputUsdPerMillion,
        output: entry.pricing.outputUsdPerMillion,
        cacheRead: entry.pricing.cacheReadUsdPerMillion,
        cacheWrite: 0,
      },
      contextWindow: entry.contextWindow,
      maxTokens: entry.maxOutputTokens ?? 8192,
    })),
    api: API_FACTORIES[api](),
  });
}

function hasCustomPresetOverrides(
  base: Provider,
  config: ProviderConfig,
): boolean {
  const defaultBase = (base.baseUrl ?? "").replace(/\/+$/u, "");
  const configuredBase = config.baseUrl?.trim().replace(/\/+$/u, "");
  const hasCustomUrl = Boolean(
    configuredBase && configuredBase !== defaultBase,
  );
  const hasExtra = (config.extraModels?.length ?? 0) > 0;
  return hasCustomUrl || hasExtra;
}

/** 为设置了代理 Base URL 或额外追加模型的内置预设 Provider 生成运行时包装器。 */
export function wrapBuiltinProvider(
  base: Provider,
  config: ProviderConfig,
): Provider {
  const defaultBase = (base.baseUrl ?? "").replace(/\/+$/u, "");
  const configuredBase = config.baseUrl?.trim().replace(/\/+$/u, "");
  const hasCustomUrl = Boolean(
    configuredBase && configuredBase !== defaultBase,
  );
  const effectiveBaseUrl = hasCustomUrl ? configuredBase! : base.baseUrl;
  const baseModels = base.getModels();
  const fallbackApi: Api =
    baseModels.find((model) => model.api === "openai-completions")?.api ??
    baseModels[0]?.api ??
    "openai-completions";

  const mergedChatModels = (): Model<Api>[] => {
    const updatedBase = base
      .getModels()
      .map((model) =>
        hasCustomUrl && configuredBase
          ? { ...model, baseUrl: configuredBase }
          : model,
      );
    const extras = config.extraModels ?? [];
    if (extras.length === 0) return updatedBase;
    const merged = [...updatedBase];
    const indexById = new Map(merged.map((model, idx) => [model.id, idx]));
    const fallbackBaseUrl =
      (hasCustomUrl && configuredBase) ||
      updatedBase[0]?.baseUrl ||
      effectiveBaseUrl ||
      "";
    for (const entry of extras) {
      const existingIndex = indexById.get(entry.id);
      const existing =
        existingIndex !== undefined ? merged[existingIndex] : undefined;
      const converted: Model<Api> = {
        id: entry.id,
        name: entry.label,
        api: existing?.api ?? fallbackApi,
        provider: base.id,
        baseUrl: existing?.baseUrl ?? fallbackBaseUrl,
        input: inputForModel(entry.supportsImages, existing?.input),
        reasoning: entry.supportsReasoning,
        cost: {
          input: entry.pricing.inputUsdPerMillion,
          output: entry.pricing.outputUsdPerMillion,
          cacheRead: entry.pricing.cacheReadUsdPerMillion,
          cacheWrite: 0,
        },
        contextWindow: entry.contextWindow,
        maxTokens: entry.maxOutputTokens ?? 8192,
      };
      if (existingIndex !== undefined) merged[existingIndex] = converted;
      else merged.push(converted);
    }
    return merged;
  };

  const wrapped: Provider & { [WRAPPED_BUILTIN]: true } = {
    [WRAPPED_BUILTIN]: true,
    id: base.id,
    name: base.name,
    baseUrl: effectiveBaseUrl,
    headers: base.headers,
    auth: base.auth,
    getModels: mergedChatModels,
    ...(base.getAllModels
      ? {
          getAllModels: () => {
            const all = base.getAllModels!();
            const nonChat = all.filter((entry) => {
              const typed = entry as { modelType?: string };
              return (
                typed.modelType !== undefined && typed.modelType !== "chat"
              );
            });
            return [
              ...mergedChatModels(),
              ...nonChat.map((entry) =>
                hasCustomUrl && configuredBase
                  ? { ...entry, baseUrl: configuredBase }
                  : entry,
              ),
            ];
          },
        }
      : {}),
    ...(base.refreshModels
      ? { refreshModels: base.refreshModels.bind(base) }
      : {}),
    ...(base.filterModels
      ? { filterModels: base.filterModels.bind(base) }
      : {}),
    ...(base.filterAllModels
      ? { filterAllModels: base.filterAllModels.bind(base) }
      : {}),
    stream: base.stream.bind(base),
    streamSimple: base.streamSimple.bind(base),
    ...(base.fetchDeferred
      ? { fetchDeferred: base.fetchDeferred.bind(base) }
      : {}),
    ...(base.cancelDeferred
      ? { cancelDeferred: base.cancelDeferred.bind(base) }
      : {}),
    ...(base.generateImages
      ? { generateImages: base.generateImages.bind(base) }
      : {}),
    ...(base.classify ? { classify: base.classify.bind(base) } : {}),
  };
  return wrapped;
}

/** 全部Pi内置Provider，加上配置中的自定义Provider。 */
export function createRuntimeModels(
  options?: CreateModelsOptions,
): MutableModels {
  return builtinModels(options);
}

export function isUserDefined(provider: ProviderConfig): boolean {
  return provider.kind !== "builtin";
}

export function registerCustomProviders(
  models: MutableModels,
  config: ModelConfig,
): void {
  const wantedCustom = new Set<string>();
  for (const provider of config.providers) {
    if (!isUserDefined(provider) || !provider.enabled) continue;
    wantedCustom.add(provider.id);
    models.setProvider(customPiProvider(provider));
  }

  const byId = new Map(config.providers.map((item) => [item.id, item]));
  const builtinIds = new Set<string>();
  for (const base of builtinProviders()) {
    builtinIds.add(base.id);
    const cfg = byId.get(base.id);
    if (
      cfg &&
      !isUserDefined(cfg) &&
      cfg.enabled &&
      hasCustomPresetOverrides(base, cfg)
    ) {
      models.setProvider(wrapBuiltinProvider(base, cfg));
    } else {
      const current = models.getProvider(base.id);
      if (current && WRAPPED_BUILTIN in current) {
        models.setProvider(base);
      }
    }
  }

  for (const provider of models.getProviders())
    if (!builtinIds.has(provider.id) && !wantedCustom.has(provider.id))
      models.deleteProvider(provider.id);
}
