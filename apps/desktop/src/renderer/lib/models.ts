/** 换模型时尽量沿用原思考强度；不支持就取接近的高档，而不是退到列表第一项（常是 off）。 */
export function pickReasoning(supported: string[], current: string): string {
  if (supported.includes(current) || supported.length === 0) return current;
  return (
    ["high", "medium", "low"].find((level) => supported.includes(level)) ??
    supported[0] ??
    current
  );
}

/** 侧栏紧凑显示：去掉常见前缀，如 deepseek-v4-pro → v4-pro。 */
export const shortModel = (id: string): string => id.replace(/^deepseek-/u, "");

/** 格式化上下文长度，如 1000000 -> "1M"、128000 -> "128K"。 */
export function formatContextWindow(tokens?: number): string {
  if (!tokens || tokens <= 0) return "";
  if (tokens >= 1_000_000) {
    return `${(tokens / 1_000_000).toFixed(1).replace(/\.0$/u, "")}M`;
  }
  if (tokens >= 1_000) return `${Math.round(tokens / 1_000)}K`;
  return String(tokens);
}

const fmtUsd = (n: number): string =>
  n === 0 ? "0" : Number(n.toFixed(4)).toString();

/** 格式化输入/输出百万 token 美元单价，未知价格返回明确文案。 */
export function formatModelPrice(
  pricing?: { inputUsdPerMillion: number; outputUsdPerMillion: number },
  pricingSource?: string,
): string {
  if (!pricing || pricingSource === "unknown") return "价格未知";
  return `$${fmtUsd(pricing.inputUsdPerMillion)} / $${fmtUsd(pricing.outputUsdPerMillion)}`;
}

const API_SHORT_LABELS: Record<string, string> = {
  "openai-completions": "OpenAI Chat",
  "openai-responses": "OpenAI Responses",
  "anthropic-messages": "Anthropic",
  "google-generative-ai": "Google Gemini",
};

export function apiProtocolLabel(api?: string): string {
  if (!api) return "OpenAI 兼容";
  return API_SHORT_LABELS[api] ?? api;
}
