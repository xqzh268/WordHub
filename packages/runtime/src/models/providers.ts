import {
  createProvider,
  envApiKeyAuth,
  getSupportedThinkingLevels,
  type AnthropicMessagesCompat,
  type Api,
  type CreateModelsOptions,
  type Model,
  type ModelCost,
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
  ContextWindowSource,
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
  /** 从其他工具导入时的来源；编辑时不传则保留原值。 */
  origin?: ProviderConfig["origin"];
  models: Array<{
    id: string;
    label?: string;
    contextWindow?: number;
    /** contextWindow的来源；填了数值却没有说明来源时视为用户填写。 */
    contextWindowSource?: ContextWindowSource;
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

export const isCustomApi = (api: string): api is CustomProviderApi =>
  Object.hasOwn(API_FACTORIES, api);

/** 没有填写、目录也认不出时采用的上下文长度。 */
const DEFAULT_CONTEXT_WINDOW = 128_000;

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

/** 预设里某个模型实际使用的协议与官方地址；同一预设的模型可能分属不同协议。 */
export function presetEndpoint(
  id: string,
  modelId: string,
): { api?: Api; baseUrl?: string } {
  const models =
    builtinProviders()
      .find((item) => item.id === id)
      ?.getModels() ?? [];
  const api = defaultApiForPreset(id);
  const model =
    models.find((item) => item.id === modelId) ??
    models.find((item) => item.api === api);
  return {
    api: model?.api ?? api,
    baseUrl: model?.baseUrl || defaultBaseUrlForPreset(id),
  };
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

/** 按模型ID前缀判断原厂在Pi目录里的Provider ID。 */
const NATIVE_PROVIDERS: Array<[RegExp, string]> = [
  [/^claude-/iu, "anthropic"],
  [/^(?:gpt-|chatgpt-|o\d)/iu, "openai"],
  [/^deepseek-/iu, "deepseek"],
  [/^gemini-/iu, "google"],
  [/^grok-/iu, "xai"],
  [/^kimi-/iu, "moonshotai"],
  [/^glm-/iu, "zai"],
  [/^minimax-/iu, "minimax"],
  [/^mimo-/iu, "xiaomi"],
  [/^(?:mistral|ministral|magistral|codestral|devstral)-/iu, "mistral"],
];

const bareModelId = (id: string): string => id.slice(id.lastIndexOf("/") + 1);

const nativeProvider = (id: string): string | undefined =>
  NATIVE_PROVIDERS.find(([pattern]) => pattern.test(bareModelId(id)))?.[1];

/** Pi内置目录随程序发布、运行中不变，展开一次即可。 */
let catalogCache: Model<Api>[] | undefined;
const catalogModels = (): Model<Api>[] =>
  (catalogCache ??= builtinProviders().flatMap((provider) => [
    ...provider.getModels(),
  ]));

/**
 * 在Pi目录里找同名模型：先看指定的provider，再看原厂，最后取遍历到的第一个。
 * 传api时后两步只考虑同一协议的条目。
 */
function catalogModel(
  id: string,
  options: { api?: Api; provider?: string } = {},
): Model<Api> | undefined {
  const bare = bareModelId(id);
  const named = catalogModels().filter(
    (model) => model.id === id || model.id === bare,
  );
  const own = options.provider
    ? named.find((model) => model.provider === options.provider)
    : undefined;
  if (own) return own;
  const candidates = options.api
    ? named.filter((model) => model.api === options.api)
    : named;
  const native = nativeProvider(id);
  return candidates.find((model) => model.provider === native) ?? candidates[0];
}

/** 按模型ID在Pi内置目录里找同名模型（网关常转发官方模型），用其价格和能力作参考；优先指定的provider，其次原厂条目。 */
export function catalogMatch(
  id: string,
  provider?: string,
): ModelCatalogEntry | undefined {
  const model = catalogModel(id, { provider });
  return model && catalogEntry(model);
}

/** 模型原厂使用的协议；目录未收录该模型时取原厂的首个模型，认不出原厂则为undefined。 */
export function nativeApi(id: string): Api | undefined {
  const native = nativeProvider(id);
  if (!native) return undefined;
  const own = catalogModel(id, { provider: native });
  return own?.provider === native
    ? own.api
    : catalogModels().find((model) => model.provider === native)?.api;
}

/** 目录给出的思考档位；wanted为用户手填档位，与目录取交集，交集为空则用目录档位。 */
function catalogLevels(
  id: string,
  options: { api?: Api; provider?: string },
  wanted?: ReasoningLevel[],
): ReasoningLevel[] | undefined {
  const model = [catalogModel(id, options), catalogModel(id)].find(
    (item) => item?.reasoning,
  );
  if (!model) return undefined;
  const supported = getSupportedThinkingLevels(model) as ReasoningLevel[];
  return supported.some((level) => wanted?.includes(level))
    ? supported.filter((level) => level === "off" || wanted?.includes(level))
    : supported;
}

/** 没有用户、接口或探测的数值时采用的上下文：目录值，否则默认值。 */
export function automaticContext(
  id: string,
): Required<Pick<ModelCatalogEntry, "contextWindow" | "contextWindowSource">> {
  const matched = catalogMatch(id);
  return matched
    ? {
        contextWindow: matched.contextWindow,
        contextWindowSource: "catalog",
      }
    : {
        contextWindow: DEFAULT_CONTEXT_WINDOW,
        contextWindowSource: "default",
      };
}

/** 给旧配置推断上下文来源；当时只能用默认值的模型，目录后来收录则改用目录值。 */
export function healContextSource(entry: ModelCatalogEntry): ModelCatalogEntry {
  if (entry.contextWindowSource && entry.contextWindowSource !== "default")
    return entry;
  const automatic = automaticContext(entry.id);
  if (entry.contextWindowSource === "default")
    return automatic.contextWindowSource === "catalog"
      ? { ...entry, ...automatic }
      : entry;
  return {
    ...entry,
    contextWindowSource:
      entry.contextWindow === automatic.contextWindow
        ? automatic.contextWindowSource
        : "user",
  };
}

/** 早先保存时目录还没有的模型，现在已收录则补上价格与档位。 */
export function healCatalogEntry(
  entry: ModelCatalogEntry,
  api?: Api,
): ModelCatalogEntry {
  if (entry.pricingSource !== "unknown") return entry;
  const matched = catalogMatch(entry.id);
  if (!matched) return entry;
  const levels = entry.supportsReasoning
    ? catalogLevels(entry.id, { api })
    : undefined;
  return {
    ...entry,
    pricing: matched.pricing,
    pricingSource: "catalog",
    ...(levels ? { supportedReasoning: levels } : {}),
  };
}

/**
 * 从目录继承运行所需的元数据。只取描述模型本身的字段：
 * - Anthropic协议：是否必须用自适应思考、是否接受temperature；
 * - OpenAI协议的compat描述的都是某家接口（字段名、角色、缓存、严格模式等），由Pi按地址判断，不继承。
 */
function inheritedMetadata(
  id: string,
  api: Api,
  provider?: string,
): Pick<Model<Api>, "thinkingLevelMap" | "compat"> {
  const source = catalogModel(id, { api, provider });
  if (!source) return {};
  const compat: AnthropicMessagesCompat = {};
  if (api === "anthropic-messages") {
    const { forceAdaptiveThinking, supportsTemperature } = (source.compat ??
      {}) as AnthropicMessagesCompat;
    if (forceAdaptiveThinking !== undefined)
      compat.forceAdaptiveThinking = forceAdaptiveThinking;
    if (supportsTemperature !== undefined)
      compat.supportsTemperature = supportsTemperature;
  }
  return {
    ...(source.thinkingLevelMap
      ? { thinkingLevelMap: source.thinkingLevelMap }
      : {}),
    ...(Object.keys(compat).length > 0 ? { compat } : {}),
  };
}

/** 价格来自目录时用目录的完整价格（含缓存写入与分段价格）；用户填写的原样使用。 */
function runtimeCost(entry: ModelCatalogEntry): ModelCost {
  const catalog =
    entry.pricingSource === "catalog" ? catalogModel(entry.id) : undefined;
  return (
    catalog?.cost ?? {
      input: entry.pricing.inputUsdPerMillion,
      output: entry.pricing.outputUsdPerMillion,
      cacheRead: entry.pricing.cacheReadUsdPerMillion,
      cacheWrite: 0,
    }
  );
}

export const CONTEXT_WINDOW_SOURCES: ContextWindowSource[] = [
  "user",
  "remote",
  "catalog",
  "probe",
  "default",
];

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
  /** 所属服务商的协议；预设服务商另传其ID，档位以它自己的目录条目为先。 */
  target: { api?: Api; provider?: string } = {},
): ModelCatalogEntry[] {
  const seen = new Set<string>();
  return models.map((model) => {
    const id = model.id.trim();
    if (!id) throw new Error("模型ID不能为空");
    if (seen.has(id)) throw new Error(`模型ID重复：${id}`);
    seen.add(id);
    // 没有说明时以目录为准，认不出的模型按不支持思考处理。
    const reasoning =
      model.reasoning ?? catalogMatch(id)?.supportsReasoning ?? false;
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
    const context =
      model.contextWindow === undefined
        ? automaticContext(id)
        : {
            contextWindow: model.contextWindow,
            contextWindowSource: model.contextWindowSource ?? ("user" as const),
          };
    const maxOutputTokens =
      model.maxOutputTokens ?? matched?.maxOutputTokens ?? 8192;
    if (!Number.isInteger(maxOutputTokens) || maxOutputTokens < 1)
      throw new Error(`${id}的最大输出必须是正整数`);
    const levels: ReasoningLevel[] = !reasoning
      ? ["off"]
      : (catalogLevels(id, target, model.reasoningLevels) ??
        (model.reasoningLevels?.length
          ? REASONING_LEVELS.filter(
              (level) =>
                level === "off" || model.reasoningLevels?.includes(level),
            )
          : DEFAULT_REASONING));
    if (!Number.isInteger(context.contextWindow) || context.contextWindow < 1)
      throw new Error(`${id}的上下文长度必须是正整数`);
    if (!CONTEXT_WINDOW_SOURCES.includes(context.contextWindowSource))
      throw new Error(`${id}的上下文来源无效`);
    return {
      id,
      label: model.label?.trim() || id,
      ...context,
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

/** Anthropic SDK会自己拼 /v1/messages，交给它的地址不能再带 /v1。 */
export function anthropicBaseUrl(baseUrl: string): string {
  return baseUrl.replace(/\/+$/u, "").replace(/\/v1$/u, "");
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
    ...(input.origin
      ? { origin: { source: input.origin.source, key: input.origin.key } }
      : {}),
    models: buildCatalogModels(input.models, { api: input.api }),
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
  const baseUrl =
    api === "anthropic-messages"
      ? anthropicBaseUrl(config.baseUrl)
      : config.baseUrl;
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
      ...inheritedMetadata(entry.id, api),
      cost: runtimeCost(entry),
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
  const hasContext = Object.keys(config.contextOverrides ?? {}).length > 0;
  return hasCustomUrl || hasExtra || hasContext;
}

/** 为设置了代理 Base URL、额外追加模型或上下文覆盖的内置预设 Provider 生成运行时包装器。 */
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
  const baseUrlFor = (api: Api | undefined, url: string): string =>
    api === "anthropic-messages" ? anthropicBaseUrl(url) : url;
  const baseModels = base.getModels();
  const fallbackApi: Api =
    baseModels.find((model) => model.api === "openai-completions")?.api ??
    baseModels[0]?.api ??
    "openai-completions";

  const mergedChatModels = (): Model<Api>[] => {
    const updatedBase = base.getModels().map((model) => {
      const contextWindow = config.contextOverrides?.[model.id]?.value;
      return {
        ...model,
        ...(hasCustomUrl && configuredBase
          ? { baseUrl: baseUrlFor(model.api, configuredBase) }
          : {}),
        ...(contextWindow ? { contextWindow } : {}),
      };
    });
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
      const api = existing?.api ?? fallbackApi;
      const converted: Model<Api> = {
        id: entry.id,
        name: entry.label,
        api,
        provider: base.id,
        baseUrl: baseUrlFor(api, existing?.baseUrl ?? fallbackBaseUrl),
        input: inputForModel(entry.supportsImages, existing?.input),
        reasoning: entry.supportsReasoning,
        ...inheritedMetadata(entry.id, api, existing && base.id),
        cost: runtimeCost(entry),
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
