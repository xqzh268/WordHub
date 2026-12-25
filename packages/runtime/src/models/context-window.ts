import type { ContextWindowSource } from "../types.js";
import {
  isTimeout,
  probeHeaders,
  probeRequest,
  PROBE_TIMEOUT_MS,
  statusReason,
} from "./endpoints.js";
import {
  catalogMatch,
  isCustomApi,
  normalizeHttpBaseUrl,
} from "./providers.js";
import { redactSecrets } from "./redact.js";
import { fetchRemoteModels } from "./remote.js";

export type ContextDetection = {
  contextWindow?: number;
  source?: Extract<ContextWindowSource, "remote" | "catalog" | "probe">;
  message?: string;
};

/** 远超任何模型的输出上限，用来让服务商在报错里说出真实上下文。 */
const OVERSIZED_OUTPUT = 100_000_000;
/** 范围外的数字多半是我们发出的上限、请求本身的token数或编号。 */
const MIN_CONTEXT = 1024;
const MAX_CONTEXT = 20_000_000;
const MAX_ERROR_LENGTH = 20_000;

const inRange = (value: number): boolean =>
  Number.isInteger(value) && value >= MIN_CONTEXT && value <= MAX_CONTEXT;

const CONTEXT_TERM =
  /context[\s_-]?(?:length|window|size|limit)|max_model_len|max_position_embeddings|n_ctx|上下文(?:长度|窗口|大小|上限|限制)?/giu;
const NUMBER = /(?<![\w.-])(\d+(?:\.\d+)?)\s*([km](?![a-z]))?(?![\w-]|\.\d)/giu;
const OUTPUT_TERM =
  /max_(?:completion_|output_|new_)?tokens|output|completion|输出|生成|补全/iu;
/** 数字后面紧跟的说明，如“16384 completion tokens”。 */
const OUTPUT_AFTER =
  /^\s*(?:个)?\s*(?:tokens?\s*)?(?:的)?\s*(?:(?:of|for|in|the|max|maximum)\s+)*(?:output|completion|generated|max_|输出|生成|补全)/iu;
const LIMIT_TERM =
  /(?:limit|maximum|max|at most|up to|exceeds?|最大|最多|上限|限制)[^\d]{0,30}$/iu;

type Found = { value: number; start: number; end: number };

function numbersIn(text: string): Found[] {
  return [...text.matchAll(NUMBER)].map((match) => {
    const unit = match[2]?.toLowerCase();
    const scale = unit === "k" ? 1_000 : unit === "m" ? 1_000_000 : 1;
    return {
      value: Math.round(Number(match[1]) * scale * 1_000) / 1_000,
      start: match.index,
      end: match.index + match[0].length,
    };
  });
}

/** 从服务商的报错里找上下文长度；只认明确说上下文的数字，输出上限一律不算。 */
export function parseContextWindow(message: string): number | undefined {
  const text = message
    .slice(0, MAX_ERROR_LENGTH)
    .replaceAll(/(\d),(?=\d{3}(?!\d))/gu, "$1");
  for (const term of text.matchAll(CONTEXT_TERM)) {
    // “200000-token context window”
    const before =
      /(?<![\w.-])(\d+)[\s-]?(?:tokens?)?\s*(?:max(?:imum)?\s+)?$/iu.exec(
        text.slice(Math.max(0, term.index - 40), term.index),
      );
    if (before && inRange(Number(before[1]))) return Number(before[1]);

    const after = text.slice(term.index + term[0].length).slice(0, 160);
    for (const found of numbersIn(after)) {
      if (OUTPUT_TERM.test(after.slice(0, found.start))) break;
      if (!inRange(found.value)) continue;
      if (!OUTPUT_AFTER.test(after.slice(found.end))) return found.value;
      break;
    }
  }
  // 错误码说明是上下文超限，但正文只写了“最多 N”。
  if (/context_length_exceeded/iu.test(text))
    for (const clause of text.split(/[\n;；。]|\.\s/u)) {
      if (OUTPUT_TERM.test(clause)) continue;
      const found = numbersIn(clause).find(
        (item) =>
          inRange(item.value) && LIMIT_TERM.test(clause.slice(0, item.start)),
      );
      if (found) return found.value;
    }
  return undefined;
}

/** 把报错JSON摊平成“字段: 值”，各家的数字可能在message里，也可能是单独字段。 */
function errorText(body: string): string {
  const lines: string[] = [];
  const visit = (value: unknown, key: string): void => {
    if (value && typeof value === "object")
      for (const [name, item] of Object.entries(value)) visit(item, name);
    else if (typeof value === "string" || typeof value === "number")
      lines.push(`${key}: ${value}`);
  };
  try {
    visit(JSON.parse(body), "error");
    return lines.join("\n");
  } catch {
    return body;
  }
}

/** 发一次输出上限远超任何模型的极小请求，从报错里读出上下文；不重试。 */
async function probeContextWindow(input: {
  baseUrl: string;
  api: string;
  model: string;
  apiKey?: string;
  doFetch: typeof fetch;
  timeoutMs: number;
}): Promise<{ contextWindow?: number; reason?: string }> {
  const { api, apiKey } = input;
  if (!isCustomApi(api)) return {};
  const { url, body } = probeRequest(
    api,
    input.baseUrl,
    input.model,
    OVERSIZED_OUTPUT,
  );
  try {
    const response = await input.doFetch(url, {
      method: "POST",
      headers: probeHeaders(api, apiKey),
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(input.timeoutMs),
    });
    if (response.ok) {
      // 服务商自行截断了上限并开始作答，内容没有用处。
      await response.body?.cancel().catch(() => undefined);
      return {};
    }
    const contextWindow = parseContextWindow(errorText(await response.text()));
    if (contextWindow) return { contextWindow };
    return response.status === 400 || response.status === 422
      ? {}
      : {
          reason: `${statusReason(response.status)}（HTTP ${response.status}）`,
        };
  } catch (error) {
    return {
      reason: isTimeout(error)
        ? "请求超时"
        : redactSecrets(
            `无法连接服务商：${error instanceof Error ? error.message : String(error)}`,
            apiKey,
          ),
    };
  }
}

/** 检测模型的上下文长度：服务商接口 → Pi目录 → 探测请求，得到即停。 */
export async function detectContextWindow(input: {
  /** 预设服务商可能没有统一地址，此时只查目录。 */
  baseUrl?: string;
  api: string;
  model: string;
  /** 预设服务商的ID，优先用它自己的目录条目。 */
  provider?: string;
  apiKey?: string;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
}): Promise<ContextDetection> {
  const model = input.model.trim();
  if (!model) throw new Error("请先填写要检测的模型ID");
  const baseUrl = input.baseUrl?.trim()
    ? normalizeHttpBaseUrl(input.baseUrl)
    : undefined;
  if (baseUrl) {
    const listed = await fetchRemoteModels({
      baseUrl,
      api: input.api,
      apiKey: input.apiKey,
      fetchImpl: input.fetchImpl,
      timeoutMs: input.timeoutMs,
    }).catch(() => []);
    const remote = listed.find((item) => item.id === model);
    if (remote?.contextWindow && remote.contextWindowSource === "remote")
      return { contextWindow: remote.contextWindow, source: "remote" };
  }
  const matched = catalogMatch(model, input.provider);
  if (matched)
    return { contextWindow: matched.contextWindow, source: "catalog" };
  const probed = baseUrl
    ? await probeContextWindow({
        baseUrl,
        api: input.api,
        model,
        apiKey: input.apiKey,
        doFetch: input.fetchImpl ?? fetch,
        timeoutMs: input.timeoutMs ?? PROBE_TIMEOUT_MS,
      })
    : {};
  if (probed.contextWindow)
    return { contextWindow: probed.contextWindow, source: "probe" };
  return {
    message: probed.reason
      ? `未检测到上下文长度，可手动填写（${probed.reason}）`
      : "未检测到上下文长度，可手动填写",
  };
}
