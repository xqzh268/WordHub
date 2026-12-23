import { DEFAULT_CONTEXT_MAX_TOKENS } from "./builder.js";

export type ModelWindow = { contextWindow: number; maxOutputTokens: number };

export type ContextLimits = {
  /** 留出输出空间后，单次请求可用的输入。 */
  inputLimit: number;
  /** 首次请求里指令、附件、资料与历史的总量。 */
  initialTokens: number;
  /** 下一次输入达到这个量时压缩。 */
  compactAt: number;
};

const MIN_OUTPUT_RESERVE = 8192;
const MAX_INITIAL_TOKENS = 40_000;
const MAX_COMPACT_AT = 200_000;

/** 按模型窗口分配输入。 */
export function contextLimits({
  contextWindow,
  maxOutputTokens,
}: ModelWindow): ContextLimits {
  const outputReserve = Math.min(
    maxOutputTokens,
    Math.max(MIN_OUTPUT_RESERVE, Math.floor(contextWindow * 0.2)),
  );
  const inputLimit = Math.max(
    contextWindow - outputReserve,
    Math.ceil(contextWindow / 2),
  );
  return {
    inputLimit,
    initialTokens: Math.min(
      Math.max(
        DEFAULT_CONTEXT_MAX_TOKENS,
        Math.min(MAX_INITIAL_TOKENS, Math.floor(contextWindow * 0.1)),
      ),
      Math.floor(inputLimit * 0.4),
    ),
    compactAt: Math.min(Math.floor(inputLimit * 0.75), MAX_COMPACT_AT),
  };
}
