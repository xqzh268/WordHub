import { retryProviderRequest } from "@earendil-works/pi-ai/utils/provider-retry";

/**
 * 正式调用模型时的重试次数。Pi 的退避从 0.5 秒翻倍、封顶 8 秒（另有至多 25% 的随机缩短），
 * 10 次合计约 42～56 秒，用来等过中转站按分钟计的限流；服务商给出 Retry-After 时以它为准。
 */
export const MODEL_MAX_RETRIES = 10;

/**
 * 回答到一半断流时，重发这一轮的次数。长时间思考期间连接最容易被中途重置；
 * 工具要等整条回答收完才执行，所以重发不会造成重复写入，但已产生的输出仍会计费。
 */
export const STREAM_MAX_RETRIES = 3;

class RateLimitedError extends Error {
  readonly status = 429;
  readonly headers: Headers;
  constructor(response: Response) {
    super("HTTP 429");
    this.headers = response.headers;
  }
}

/**
 * 只重试 429 的 fetch，退避规则与中断处理沿用 Pi。
 * 供启用预算的调用使用：429 表示请求未被受理、不会计费，可以在同一笔预留内重发；
 * 5xx 和断线可能已经产生费用，不在这里重试。
 */
export function rateLimitRetryFetch(
  base: typeof fetch | undefined,
  maxRetries: number,
): typeof fetch {
  return async (input, init) => {
    const signal = init?.signal ?? undefined;
    let limited: Response | undefined;
    try {
      return await retryProviderRequest(
        async () => {
          await limited?.body?.cancel();
          limited = undefined;
          const response = await (base ?? globalThis.fetch)(input, init);
          if (response.status !== 429) return response;
          limited = response;
          throw new RateLimitedError(response);
        },
        { maxRetries, signal },
      );
    } catch (error) {
      // 次数用尽或要求等待过久时把最后一次 429 原样交回，由适配器生成错误信息。
      if (limited && !signal?.aborted) return limited;
      throw error;
    }
  };
}
