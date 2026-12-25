/** 代理自身出问题时的 Chromium 错误码；这类错误换服务商、换密钥都没用，要让用户去查代理。 */
import { m } from "../i18n";
const PROXY_ERROR =
  /PROXY|TUNNEL_CONNECTION|SOCKS_CONNECTION|MANDATORY_PROXY|PAC_/u;

const netCode = (error: unknown): string | undefined =>
  error instanceof Error
    ? /net::(ERR_[A-Z0-9_]+)/u.exec(error.message)?.[1]
    : undefined;

/** Chromium 的错误文本换成 Node fetch 的说法，重试与断流重发按这些文字识别可重试的错误。 */
function translate(
  error: unknown,
  stage: "fetch failed" | "terminated",
  signal: AbortSignal | null | undefined,
): unknown {
  // 超时与取消都以 AbortError 抛出，还原成 signal 自己的原因才能区分
  if (signal?.aborted) return signal.reason;
  const code = netCode(error);
  if (!code) return error;
  return new TypeError(
    PROXY_ERROR.test(code)
      ? m("{stage}：系统代理不可用（{code}），请检查代理软件是否在运行", {
          stage,
          code,
        })
      : `${stage} (${code})`,
    { cause: error },
  );
}

/**
 * 用 Chromium 网络栈实现的 fetch。它跟随系统代理（含 PAC、SOCKS、绕过名单，中途开关也生效），
 * 而 Node 自带的 fetch 不看系统设置。行为对齐 Node：不带 Cookie、不用缓存。
 */
export function createSystemFetch(netFetch: typeof fetch): typeof fetch {
  return async (input, init) => {
    const signal =
      init?.signal ?? (input instanceof Request ? input.signal : undefined);
    let response: Response;
    try {
      response = await netFetch(input, {
        ...init,
        credentials: "omit",
        cache: "no-store",
      });
    } catch (error) {
      throw translate(error, "fetch failed", signal);
    }
    if (!response.body) return response;
    const reader = response.body.getReader();
    const body = new ReadableStream<Uint8Array>({
      async pull(controller) {
        try {
          const { done, value } = await reader.read();
          if (done) controller.close();
          else controller.enqueue(value);
        } catch (error) {
          controller.error(translate(error, "terminated", signal));
        }
      },
      cancel: (reason) => reader.cancel(reason),
    });
    const wrapped = new Response(body, {
      status: response.status,
      statusText: response.statusText,
      headers: response.headers,
    });
    // 新建的 Response 没有地址，调用方会用它判断重定向后的位置
    Object.defineProperty(wrapped, "url", { value: response.url });
    return wrapped;
  };
}
