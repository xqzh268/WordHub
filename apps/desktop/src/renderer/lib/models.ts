/** 换模型时尽量沿用原思考强度；不支持就取接近的高档，而不是退到列表第一项（常是 off）。 */
import { m, t } from "../../i18n";
export function pickReasoning(supported: string[], current: string): string {
  if (supported.includes(current) || supported.length === 0) return current;
  return (
    ["high", "medium", "low"].find((level) => supported.includes(level)) ??
    supported[0] ??
    current
  );
}

/** 侧栏紧凑显示：去掉常见前缀，如 deepseek-v4-pro → v4-pro。 */
export const shortModel = (id: string): string =>
  id.replace(/^(?:deepseek|claude)-/u, "");

/** 格式化上下文长度，如 1000000 -> "1M"、128000 -> "128K"。 */
export function formatContextWindow(tokens?: number): string {
  if (!tokens || tokens <= 0) return "";
  if (tokens >= 1_000_000) {
    return `${(tokens / 1_000_000).toFixed(1).replace(/\.0$/u, "")}M`;
  }
  if (tokens >= 1_000) return `${Math.round(tokens / 1_000)}K`;
  return String(tokens);
}

const MAX_CONTEXT_WINDOW = 100_000_000;
export const CONTEXT_FORMAT_HINT = m("请填写 1 到 1 亿的整数，可写 200K、1M");

/** 解析上下文长度：支持 200000、200,000、200K、1.5m（K=1000，M=1000000）；空白或无效返回 undefined。 */
export function parseContextWindow(text: string): number | undefined {
  const match = /^(\d+(?:\.\d+)?|\d{1,3}(?:,\d{3})+)\s*([km])?$/iu.exec(
    text.trim(),
  );
  if (!match?.[1]) return undefined;
  const unit = match[2]?.toLowerCase();
  const scale = unit === "k" ? 1_000 : unit === "m" ? 1_000_000 : 1;
  // 小数乘以单位会有浮点误差，如 1.1M。
  const value = Number(
    (Number(match[1].replaceAll(",", "")) * scale).toFixed(3),
  );
  return Number.isInteger(value) && value >= 1 && value <= MAX_CONTEXT_WINDOW
    ? value
    : undefined;
}

const fmtUsd = (n: number): string =>
  n === 0 ? "0" : Number(n.toFixed(4)).toString();

/** 格式化输入/输出百万 token 美元单价，未知价格返回明确文案。 */
export function formatModelPrice(
  pricing?: { inputUsdPerMillion: number; outputUsdPerMillion: number },
  pricingSource?: string,
): string {
  if (!pricing || pricingSource === "unknown") return t("价格未知");
  return `$${fmtUsd(pricing.inputUsdPerMillion)} / $${fmtUsd(pricing.outputUsdPerMillion)}`;
}

const API_SHORT_LABELS: Record<string, string> = {
  "openai-completions": "OpenAI Chat",
  "openai-responses": "OpenAI Responses",
  "anthropic-messages": "Anthropic",
  "google-generative-ai": "Google Gemini",
};

export function apiProtocolLabel(api?: string): string {
  if (!api) return t("OpenAI 兼容");
  return API_SHORT_LABELS[api] ?? api;
}
