import type {
  ProviderModelEntryPayload,
  ProviderModelInputPayload,
  ProviderReasoningLevel,
} from "@wordhub/contracts";

/** 将已保存的目录模型还原成可重新提交的输入对象，避免重新保存服务商时丢失原有参数。 */
export function catalogEntryToInput(
  model: ProviderModelEntryPayload,
): ProviderModelInputPayload {
  const levels = (model.supportedReasoning ?? []).filter(
    (level): level is ProviderReasoningLevel => level !== "off",
  );
  return {
    id: model.id,
    ...(model.label !== model.id ? { label: model.label } : {}),
    contextWindow: model.contextWindow,
    ...(model.contextWindowSource
      ? { contextWindowSource: model.contextWindowSource }
      : {}),
    ...(model.maxOutputTokens
      ? { maxOutputTokens: model.maxOutputTokens }
      : {}),
    reasoning: model.supportsReasoning,
    ...(model.supportsImages !== undefined
      ? { supportsImages: model.supportsImages }
      : {}),
    ...(model.supportsReasoning && levels.length
      ? { reasoningLevels: levels }
      : {}),
    ...(model.pricingSource === "user"
      ? {
          inputUsdPerMillion: model.pricing.inputUsdPerMillion,
          outputUsdPerMillion: model.pricing.outputUsdPerMillion,
          cacheReadUsdPerMillion: model.pricing.cacheReadUsdPerMillion,
        }
      : {}),
  };
}
