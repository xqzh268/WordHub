import type { AgentMessage } from "@earendil-works/pi-agent-core";
import type {
  BuiltContext,
  ContextLayer,
  ContextManifestItem,
} from "../types.js";

export const DEFAULT_CONTEXT_MAX_TOKENS = 12000;
export const estimateTokens = (text: string): number =>
  Math.ceil(text.length / 2);

/** 取开头至多 maxChars 个字符，不切断代理对（生僻字、表情）。 */
export function sliceHead(text: string, maxChars: number): string {
  const end = Math.max(0, maxChars);
  if (end >= text.length) return text;
  return text.slice(
    0,
    /[\uD800-\uDBFF]/.test(text[end - 1] ?? "") ? end - 1 : end,
  );
}

/** 取结尾至多 maxChars 个字符，不切断代理对。 */
export function sliceTail(text: string, maxChars: number): string {
  const start = text.length - Math.max(0, maxChars);
  if (start <= 0) return text;
  return text.slice(
    /[\uDC00-\uDFFF]/.test(text[start] ?? "") ? start + 1 : start,
  );
}

export type ContextBudgetReservation = {
  maxTokens: number;
  promptTokens: number;
  attachmentTokens: number;
  remainingTokens: number;
};

export function reserveContextBudget(
  prompt: string,
  options: { attachmentText?: string; maxTokens?: number } = {},
): ContextBudgetReservation {
  const maxTokens = Math.max(
    0,
    options.maxTokens ?? DEFAULT_CONTEXT_MAX_TOKENS,
  );
  const promptTokens = estimateTokens(prompt);
  const attachmentTokens = options.attachmentText
    ? estimateTokens(options.attachmentText)
    : 0;
  const protectedTokens = promptTokens + attachmentTokens;
  if (protectedTokens > maxTokens) {
    const detail =
      attachmentTokens > 0
        ? `当前输入与附件约需 ${protectedTokens} token（当前指令约 ${promptTokens}，附件约 ${attachmentTokens}）`
        : `当前输入约需 ${protectedTokens} token`;
    const action =
      attachmentTokens > 0
        ? "请缩短当前指令、减少或拆分附件后重试。"
        : "请缩短当前指令后重试。";
    throw new Error(
      `${detail}，超过单次上下文可用预算（固定上限 ${maxTokens} token）。${action}`,
    );
  }
  return {
    maxTokens,
    promptTokens,
    attachmentTokens,
    remainingTokens: maxTokens - protectedTokens,
  };
}

export function fitContextLayers(
  layers: readonly ContextLayer[],
  maxTokens: number,
): { manifest: ContextManifestItem[]; remainingTokens: number } {
  let remaining = Math.max(0, maxTokens);
  const manifest = layers.map((layer) => {
    const layerBudget =
      layer.tokenBudget === undefined
        ? remaining
        : Math.min(remaining, Math.max(0, layer.tokenBudget));
    const maxChars = Math.max(0, layerBudget * 2);
    const text = layer.text.slice(0, maxChars);
    const estimatedTokens = estimateTokens(text);
    remaining -= estimatedTokens;
    const truncated = text.length < layer.text.length || layer.truncated;
    return {
      ...layer,
      text,
      estimatedTokens,
      ...(truncated ? { truncated: true } : {}),
    };
  });
  return { manifest, remainingTokens: Math.max(0, remaining) };
}

export function buildContextMessages(
  layers: readonly Pick<ContextManifestItem, "id" | "kind" | "text">[],
  userPrompt: string,
): AgentMessage[] {
  const contextText = layers
    .filter((layer) => layer.text.length > 0)
    .map((layer) => `【${layer.kind}:${layer.id}】\n${layer.text}`)
    .join("\n\n");
  const messages: AgentMessage[] = [];
  if (contextText)
    messages.push({
      role: "user",
      content: contextText,
      timestamp: Date.now(),
    });
  messages.push({ role: "user", content: userPrompt, timestamp: Date.now() });
  return messages;
}

export class ContextBuilder {
  constructor(public readonly maxTokens = DEFAULT_CONTEXT_MAX_TOKENS) {}

  build(layers: readonly ContextLayer[], userPrompt: string): BuiltContext {
    const budget = reserveContextBudget(userPrompt, {
      maxTokens: this.maxTokens,
    });
    const { manifest } = fitContextLayers(layers, budget.remainingTokens);
    const messages = buildContextMessages(manifest, userPrompt);
    return {
      messages,
      manifest,
      estimatedTokens:
        budget.promptTokens +
        manifest.reduce((sum, layer) => sum + layer.estimatedTokens, 0),
    };
  }
}
