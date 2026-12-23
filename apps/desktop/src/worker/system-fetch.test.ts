import { isRetryableAssistantError } from "@earendil-works/pi-ai";
import { describe, expect, it, vi } from "vitest";
import { createSystemFetch } from "./system-fetch.js";

const url = "https://relay.example.com/v1/messages";
const stream = (...parts: Array<string | Error>) =>
  new ReadableStream<Uint8Array>({
    pull(controller) {
      const part = parts.shift();
      if (part === undefined) controller.close();
      else if (part instanceof Error) controller.error(part);
      else controller.enqueue(new TextEncoder().encode(part));
    },
  });
const failure = async (promise: Promise<unknown>): Promise<Error> =>
  promise.then(
    () => {
      throw new Error("应当失败");
    },
    (error: Error) => error,
  );
const retryable = (error: Error) =>
  isRetryableAssistantError({
    role: "assistant",
    stopReason: "error",
    errorMessage: error.message,
  } as Parameters<typeof isRetryableAssistantError>[0]);

describe("跟随系统代理的 fetch", () => {
  it("原样转发请求，但不带 Cookie、不用缓存", async () => {
    const net = vi.fn<typeof fetch>(async () => new Response("好"));
    const response = await createSystemFetch(net)(url, {
      method: "POST",
      headers: { "x-api-key": "k" },
      body: "{}",
    });
    expect(await response.text()).toBe("好");
    expect(net).toHaveBeenCalledWith(url, {
      method: "POST",
      headers: { "x-api-key": "k" },
      body: "{}",
      credentials: "omit",
      cache: "no-store",
    });
  });

  it("保留状态码、响应头与地址，空响应也能处理", async () => {
    const source = new Response(stream("限流"), {
      status: 429,
      headers: { "retry-after": "3" },
    });
    Object.defineProperty(source, "url", { value: url });
    const response = await createSystemFetch(async () => source)(url);
    expect(response.status).toBe(429);
    expect(response.headers.get("retry-after")).toBe("3");
    expect(response.url).toBe(url);
    const empty = await createSystemFetch(
      async () => new Response(null, { status: 204 }),
    )(url);
    expect(empty.status).toBe(204);
  });

  it("连接失败与中途断流都能被现有重试逻辑识别", async () => {
    const refused = await failure(
      createSystemFetch(async () => {
        throw new Error("net::ERR_CONNECTION_REFUSED");
      })(url),
    );
    expect(refused).toBeInstanceOf(TypeError);
    expect(refused.message).toContain("ERR_CONNECTION_REFUSED");
    expect(retryable(refused)).toBe(true);

    const response = await createSystemFetch(
      async () =>
        new Response(
          stream("半截", new Error("net::ERR_INCOMPLETE_CHUNKED_ENCODING")),
        ),
    )(url);
    const broken = await failure(response.text());
    expect(broken.message).toContain("terminated");
    expect(retryable(broken)).toBe(true);
  });

  it("代理没开时提示检查代理", async () => {
    const error = await failure(
      createSystemFetch(async () => {
        throw new Error("net::ERR_PROXY_CONNECTION_FAILED");
      })(url),
    );
    expect(error.message).toContain("请检查代理软件");
  });

  it("超时与取消分别还原成各自的原因", async () => {
    const hang: typeof fetch = (_input, init) =>
      new Promise((_resolve, reject) =>
        init?.signal?.addEventListener("abort", () =>
          reject(new DOMException("The operation was aborted", "AbortError")),
        ),
      );
    const timeout = await failure(
      createSystemFetch(hang)(url, { signal: AbortSignal.timeout(10) }),
    );
    expect(timeout.name).toBe("TimeoutError");
    const controller = new AbortController();
    const pending = failure(
      createSystemFetch(hang)(url, { signal: controller.signal }),
    );
    controller.abort();
    expect((await pending).name).toBe("AbortError");
  });

  it("提前停止读取会取消底层连接", async () => {
    const cancel = vi.fn();
    const response = await createSystemFetch(
      async () => new Response(new ReadableStream({ cancel })),
    )(url);
    await response.body?.cancel();
    expect(cancel).toHaveBeenCalled();
  });
});
