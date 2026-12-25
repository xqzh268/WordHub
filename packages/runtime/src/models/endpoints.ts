import type { CustomProviderApi } from "../types.js";
import {
  anthropicBaseUrl,
  nativeApi,
  normalizeHttpBaseUrl,
} from "./providers.js";
import { redactSecrets } from "./redact.js";

export type EndpointProbe = {
  api: CustomProviderApi;
  status: "ok" | "unsupported" | "failed";
  message?: string;
  latencyMs?: number;
};

export type ProviderBalance = {
  supported: boolean;
  remaining?: number;
  unit?: string;
  planName?: string;
  message?: string;
};

/** 没有原厂协议可参考时的推荐顺序，也是探测顺序。 */
const PROBE_ORDER: CustomProviderApi[] = [
  "openai-completions",
  "openai-responses",
  "anthropic-messages",
];
/** OpenAI Responses 要求输出上限不低于 16。 */
const PROBE_MAX_TOKENS = 16;
export const PROBE_TIMEOUT_MS = 20_000;
const BALANCE_TIMEOUT_MS = 15_000;

type Json = Record<string, unknown>;
const asObject = (value: unknown): Json | undefined =>
  value && typeof value === "object" && !Array.isArray(value)
    ? (value as Json)
    : undefined;

const parseJson = (text: string): Json | undefined => {
  try {
    return asObject(JSON.parse(text));
  } catch {
    return undefined;
  }
};

export const isTimeout = (error: unknown): boolean =>
  error instanceof Error &&
  (error.name === "TimeoutError" || error.name === "AbortError");

export function statusReason(status: number): string {
  if (status === 401 || status === 403) return "服务商拒绝了密钥或没有权限";
  if (status === 402) return "余额不足";
  if (status === 429) return "请求过于频繁或额度用尽";
  if (status >= 500) return "服务商内部错误";
  if (status === 400) return "请求被拒绝";
  return "请求失败";
}

/** 后面接上服务商返回的原因，抹掉密钥后再截短，避免截断处留下半截密钥。 */
function withUpstream(
  reason: string,
  body: Json | undefined,
  apiKey?: string,
): string {
  const error = body?.error;
  const text =
    typeof error === "string"
      ? error
      : (asObject(error)?.message ?? body?.message);
  if (typeof text !== "string" || !text.trim()) return reason;
  const clean = redactSecrets(text.trim().replaceAll(/\s+/gu, " "), apiKey);
  return `${reason}：${clean.length > 120 ? `${clean.slice(0, 120)}…` : clean}`;
}

/** 地址拼法与 Pi 实际调用一致，探测通过即代表运行时可用。 */
export function probeRequest(
  api: CustomProviderApi,
  base: string,
  model: string,
  maxTokens = PROBE_MAX_TOKENS,
) {
  const messages = [{ role: "user", content: "hi" }];
  if (api === "anthropic-messages")
    return {
      url: `${anthropicBaseUrl(base)}/v1/messages`,
      body: { model, max_tokens: maxTokens, messages },
    };
  if (api === "openai-responses")
    return {
      url: `${base}/responses`,
      body: {
        model,
        input: messages,
        max_output_tokens: maxTokens,
        store: false,
      },
    };
  // OpenAI 新模型只认 max_completion_tokens，其余服务商普遍支持 max_tokens。
  const field = /(?:^|\/)(?:gpt-|chatgpt-|o\d)/iu.test(model)
    ? "max_completion_tokens"
    : "max_tokens";
  return {
    url: `${base}/chat/completions`,
    body: { model, messages, [field]: maxTokens },
  };
}

export function probeHeaders(
  api: CustomProviderApi,
  apiKey?: string,
): Record<string, string> {
  const headers: Record<string, string> = {
    accept: "application/json",
    "content-type": "application/json",
  };
  if (api === "anthropic-messages") {
    headers["anthropic-version"] = "2023-06-01";
    if (apiKey) headers["x-api-key"] = apiKey;
  } else if (apiKey) headers.authorization = `Bearer ${apiKey}`;
  return headers;
}

const RESPONSE_FIELD: Record<CustomProviderApi, string> = {
  "openai-completions": "choices",
  "openai-responses": "output",
  "anthropic-messages": "content",
};

async function probeOne(
  api: CustomProviderApi,
  input: {
    base: string;
    model: string;
    apiKey?: string;
    doFetch: typeof fetch;
    timeoutMs: number;
  },
): Promise<EndpointProbe> {
  const { base, apiKey } = input;
  const { url, body } = probeRequest(api, base, input.model);
  const versionHint =
    api !== "anthropic-messages" && !/\/v\d+$/u.test(base)
      ? "OpenAI 类接口通常需要 Base URL 以 /v1 结尾"
      : "";
  const withHint = (message: string): string =>
    versionHint ? `${message}；${versionHint}` : message;
  const startedAt = Date.now();
  const done = (
    status: EndpointProbe["status"],
    message?: string,
  ): EndpointProbe => ({
    api,
    status,
    ...(message ? { message } : {}),
    latencyMs: Math.max(1, Date.now() - startedAt),
  });
  try {
    const response = await input.doFetch(url, {
      method: "POST",
      headers: probeHeaders(api, apiKey),
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(input.timeoutMs),
    });
    const reply = parseJson(await response.text());
    if (response.status === 404 || response.status === 405)
      return done(
        "unsupported",
        withHint(
          withUpstream(
            `接口或模型不存在（HTTP ${response.status}）`,
            reply,
            apiKey,
          ),
        ),
      );
    if (!response.ok)
      return done(
        "failed",
        withUpstream(
          `${statusReason(response.status)}（HTTP ${response.status}）`,
          reply,
          apiKey,
        ),
      );
    if (!reply) return done("unsupported", withHint("接口返回的不是JSON"));
    if (reply.error)
      return done("failed", withUpstream("请求失败", reply, apiKey));
    if (!Array.isArray(reply[RESPONSE_FIELD[api]]))
      return done("unsupported", "接口返回的内容不符合该协议");
    return done("ok");
  } catch (error) {
    return done(
      "failed",
      isTimeout(error)
        ? "请求超时"
        : redactSecrets(
            `无法连接服务商：${error instanceof Error ? error.message : String(error)}`,
            apiKey,
          ),
    );
  }
}

/** 依次用三种协议各发一次极小请求（不并发、不重试，以免触发限流）。 */
export async function probeEndpoint(input: {
  baseUrl: string;
  model: string;
  apiKey?: string;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
}): Promise<{ results: EndpointProbe[]; recommended?: CustomProviderApi }> {
  const base = normalizeHttpBaseUrl(input.baseUrl);
  const model = input.model.trim();
  if (!model) throw new Error("请先填写用于探测的模型ID");
  const results: EndpointProbe[] = [];
  for (const api of PROBE_ORDER)
    results.push(
      await probeOne(api, {
        base,
        model,
        apiKey: input.apiKey,
        doFetch: input.fetchImpl ?? fetch,
        timeoutMs: input.timeoutMs ?? PROBE_TIMEOUT_MS,
      }),
    );
  const usable = results
    .filter((item) => item.status === "ok")
    .map((item) => item.api);
  const native = nativeApi(model);
  const recommended = usable.find((api) => api === native) ?? usable[0];
  return { results, ...(recommended ? { recommended } : {}) };
}

/** 有限数字或数字字符串（DeepSeek 以字符串返回金额）。 */
const amount = (value: unknown): number | undefined => {
  const number =
    typeof value === "string" && value.trim() ? Number(value) : value;
  return typeof number === "number" && Number.isFinite(number)
    ? number
    : undefined;
};
const text = (value: unknown): string | undefined =>
  typeof value === "string" && value.trim() ? value.trim() : undefined;

type BalanceFields = Omit<ProviderBalance, "supported">;

function deepseekBalance(body: Json): BalanceFields {
  const infos = (Array.isArray(body.balance_infos) ? body.balance_infos : [])
    .map(asObject)
    .map((item) => ({
      remaining: amount(item?.total_balance),
      unit: text(item?.currency),
    }))
    .filter((item) => item.remaining !== undefined);
  // 可能同时返回人民币和美元两个账户，优先显示有余额的那个。
  return infos.find((item) => item.remaining !== 0) ?? infos[0] ?? {};
}

function openrouterBalance(body: Json): BalanceFields {
  const data = asObject(body.data);
  const total = amount(data?.total_credits);
  const used = amount(data?.total_usage);
  return total === undefined || used === undefined
    ? {}
    : { remaining: total - used, unit: "USD" };
}

function relayBalance(body: Json): BalanceFields {
  const quota = asObject(body.quota);
  return {
    remaining: amount(body.remaining) ?? amount(quota?.remaining),
    unit: text(body.unit) ?? text(quota?.unit),
    planName: text(body.planName),
    ...(body.isValid === false ? { message: "服务商提示该密钥已失效" } : {}),
  };
}

/** 查询服务商余额。official 为真表示预设服务商的官方地址，不套用中转站的余额接口。 */
export async function queryProviderBalance(input: {
  baseUrl?: string;
  official?: boolean;
  apiKey?: string;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
}): Promise<ProviderBalance> {
  if (!input.baseUrl) return { supported: false };
  const base = normalizeHttpBaseUrl(input.baseUrl);
  const { hostname, origin } = new URL(base);
  const [url, read] =
    hostname === "api.deepseek.com"
      ? ([`${origin}/user/balance`, deepseekBalance] as const)
      : hostname === "openrouter.ai"
        ? ([`${origin}/api/v1/credits`, openrouterBalance] as const)
        : ([`${base.replace(/\/v1$/u, "")}/v1/usage`, relayBalance] as const);
  if (read === relayBalance && input.official) return { supported: false };
  const { apiKey } = input;
  if (!apiKey) return { supported: true, message: "尚未配置API密钥" };
  try {
    const response = await (input.fetchImpl ?? fetch)(url, {
      headers: {
        accept: "application/json",
        authorization: `Bearer ${apiKey}`,
      },
      signal: AbortSignal.timeout(input.timeoutMs ?? BALANCE_TIMEOUT_MS),
    });
    const body = parseJson(await response.text());
    const { status } = response;
    if (status === 401 || status === 403 || status === 429 || status >= 500)
      return {
        supported: true,
        message: withUpstream(
          `${statusReason(status)}（HTTP ${status}）`,
          body,
          apiKey,
        ),
      };
    if (!response.ok || !body) return { supported: false };
    const { remaining, unit, planName, message } = read(body);
    if (remaining === undefined || !Number.isFinite(remaining))
      return { supported: false };
    return {
      supported: true,
      remaining,
      ...(unit ? { unit } : {}),
      ...(planName ? { planName: redactSecrets(planName, apiKey) } : {}),
      ...(message ? { message } : {}),
    };
  } catch (error) {
    return {
      supported: true,
      message: isTimeout(error)
        ? "查询余额超时"
        : redactSecrets(
            `无法连接服务商：${error instanceof Error ? error.message : String(error)}`,
            apiKey,
          ),
    };
  }
}
