import { describe, expect, it, vi } from "vitest";
import { probeEndpoint, queryProviderBalance } from "./endpoints.js";
import { redactSecrets } from "./redact.js";

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status });
const OK = {
  "/chat/completions": { choices: [] },
  "/responses": { output: [] },
  "/v1/messages": { content: [] },
};
type Reply = () => Response | Promise<Response>;

/** 按路径后缀应答，未列出的路径返回404。 */
function server(routes: Record<string, Reply>) {
  return vi.fn<typeof fetch>(async (url) => {
    const hit = Object.entries(routes).find(([suffix]) =>
      String(url).endsWith(suffix),
    );
    return hit ? hit[1]() : new Response("not found", { status: 404 });
  });
}
const allOk = () =>
  server(
    Object.fromEntries(
      Object.entries(OK).map(([suffix, body]) => [suffix, () => json(body)]),
    ),
  );

describe("接口协议探测", () => {
  it("三种协议各请求一次且不并发，地址按 /v1 规则拼接", async () => {
    let running = 0;
    let peak = 0;
    const inner = allOk();
    const fetchImpl = vi.fn<typeof fetch>(async (url, init) => {
      peak = Math.max(peak, ++running);
      await new Promise((resolve) => setTimeout(resolve, 2));
      running--;
      return inner(url, init);
    });
    const { results } = await probeEndpoint({
      baseUrl: "https://relay.example.com/v1/",
      model: "some-model",
      apiKey: "key-1",
      fetchImpl,
    });
    expect(peak).toBe(1);
    expect(fetchImpl.mock.calls.map(([url]) => String(url))).toEqual([
      "https://relay.example.com/v1/chat/completions",
      "https://relay.example.com/v1/responses",
      "https://relay.example.com/v1/messages",
    ]);
    expect(results.map((item) => item.status)).toEqual(["ok", "ok", "ok"]);
    expect(fetchImpl.mock.calls[0]?.[1]?.headers).toMatchObject({
      authorization: "Bearer key-1",
    });
    expect(fetchImpl.mock.calls[2]?.[1]?.headers).toMatchObject({
      "x-api-key": "key-1",
      "anthropic-version": "2023-06-01",
    });
  });

  it("推荐协议以原厂优先，原厂不可用时按固定顺序", async () => {
    const recommend = async (model: string, fetchImpl = allOk()) =>
      (
        await probeEndpoint({
          baseUrl: "https://relay.example.com",
          model,
          fetchImpl,
        })
      ).recommended;
    expect(await recommend("claude-haiku-5-5")).toBe("anthropic-messages");
    expect(await recommend("claude-not-in-catalog")).toBe("anthropic-messages");
    expect(await recommend("gpt-5.5")).toBe("openai-responses");
    expect(await recommend("deepseek-flash")).toBe("openai-completions");
    expect(await recommend("whatever")).toBe("openai-completions");
    expect(
      await recommend(
        "claude-haiku-5-5",
        server({ "/responses": () => json(OK["/responses"]) }),
      ),
    ).toBe("openai-responses");
    expect(await recommend("claude-haiku-5-5", server({}))).toBeUndefined();
  });

  it("区分接口不存在与请求失败，且不重试", async () => {
    const statuses = async (reply: Reply) => {
      const fetchImpl = vi.fn<typeof fetch>(async () => reply());
      const { results } = await probeEndpoint({
        baseUrl: "https://relay.example.com/v1",
        model: "m",
        fetchImpl,
      });
      expect(fetchImpl).toHaveBeenCalledTimes(3);
      return new Set(results.map((item) => item.status));
    };
    for (const status of [404, 405])
      expect(await statuses(() => json({}, status))).toEqual(
        new Set(["unsupported"]),
      );
    expect(await statuses(() => new Response("<html></html>"))).toEqual(
      new Set(["unsupported"]),
    );
    for (const status of [400, 401, 403, 429, 500, 503])
      expect(await statuses(() => json({}, status))).toEqual(
        new Set(["failed"]),
      );
    expect(await statuses(() => json({ error: { message: "x" } }))).toEqual(
      new Set(["failed"]),
    );
  });

  it("超时算失败；错误信息抹掉密钥原文", async () => {
    const hang = vi.fn<typeof fetch>(
      (_url, init) =>
        new Promise((_resolve, reject) => {
          init?.signal?.addEventListener("abort", () =>
            reject(init.signal?.reason),
          );
        }),
    );
    const timedOut = await probeEndpoint({
      baseUrl: "https://relay.example.com",
      model: "m",
      fetchImpl: hang,
      timeoutMs: 5,
    });
    expect(timedOut.results[0]).toMatchObject({
      status: "failed",
      message: "请求超时",
    });

    const key = "relay_secret_123456";
    const leaked = await probeEndpoint({
      baseUrl: "https://relay.example.com",
      model: "m",
      apiKey: key,
      fetchImpl: async () =>
        json({ error: { message: `${"x".repeat(110)} ${key}` } }, 401),
    });
    expect(JSON.stringify(leaked)).not.toContain("relay_sec");
    const thrown = await probeEndpoint({
      baseUrl: "https://relay.example.com",
      model: "m",
      apiKey: key,
      fetchImpl: async () => {
        throw new Error(`bad header ${key}`);
      },
    });
    expect(JSON.stringify(thrown)).not.toContain(key);
  });
});

describe("服务商余额", () => {
  const query = (
    baseUrl: string,
    body: unknown,
    status = 200,
    extra: { official?: boolean } = {},
  ) => {
    const fetchImpl = vi.fn<typeof fetch>(async () => json(body, status));
    return {
      fetchImpl,
      result: queryProviderBalance({
        baseUrl,
        apiKey: "relay-key",
        fetchImpl,
        ...extra,
      }),
    };
  };

  it("DeepSeek、OpenRouter与sub2api类中转", async () => {
    const deepseek = query(
      "https://api.deepseek.com",
      {
        balance_infos: [
          { currency: "USD", total_balance: "0.00" },
          { currency: "CNY", total_balance: "110.50" },
        ],
      },
      200,
      { official: true },
    );
    expect(await deepseek.result).toEqual({
      supported: true,
      remaining: 110.5,
      unit: "CNY",
    });
    expect(deepseek.fetchImpl.mock.calls[0]?.[0]).toBe(
      "https://api.deepseek.com/user/balance",
    );

    const openrouter = query("https://openrouter.ai/api/v1", {
      data: { total_credits: 10, total_usage: 2.5 },
    });
    expect(await openrouter.result).toEqual({
      supported: true,
      remaining: 7.5,
      unit: "USD",
    });
    expect(openrouter.fetchImpl.mock.calls[0]?.[0]).toBe(
      "https://openrouter.ai/api/v1/credits",
    );

    const relay = query("https://relay.example.com/v1", {
      isValid: true,
      planName: "按量",
      remaining: 3.2,
      unit: "USD",
    });
    expect(await relay.result).toEqual({
      supported: true,
      remaining: 3.2,
      unit: "USD",
      planName: "按量",
    });
    const [url, init] = relay.fetchImpl.mock.calls[0]!;
    expect(url).toBe("https://relay.example.com/v1/usage");
    expect(init?.headers).toMatchObject({ authorization: "Bearer relay-key" });

    expect(
      await query("https://relay.example.com", {
        quota: { remaining: 8, unit: "USD" },
      }).result,
    ).toEqual({ supported: true, remaining: 8, unit: "USD" });
  });

  it("没有余额接口、非JSON或金额不是有限数字时为不支持", async () => {
    const relay = "https://relay.example.com/v1";
    const unsupported = { supported: false };
    expect(await query(relay, {}, 404).result).toEqual(unsupported);
    for (const remaining of ["NaN", "Infinity", null, "很多", undefined])
      expect(await query(relay, { remaining }).result).toEqual(unsupported);
    expect(
      await queryProviderBalance({
        baseUrl: relay,
        apiKey: "k",
        fetchImpl: async () => new Response("<html></html>"),
      }),
    ).toEqual(unsupported);
    const official = query("https://api.openai.com/v1", {}, 200, {
      official: true,
    });
    expect(await official.result).toEqual(unsupported);
    expect(official.fetchImpl).not.toHaveBeenCalled();
  });

  it("密钥被拒时说明原因，不泄露密钥", async () => {
    const result = await query(
      "https://relay.example.com",
      { error: { message: "invalid relay-key" } },
      401,
    ).result;
    expect(result.supported).toBe(true);
    expect(result.remaining).toBeUndefined();
    expect(result.message).toContain("401");
    expect(result.message).not.toContain("relay-key");
  });
});

it("抹密钥：按原文替换并保留 sk- 兜底", () => {
  expect(redactSecrets("a k.1+x b sk-abc_1 c", "k.1+x", undefined, "")).toBe(
    "a [已隐藏] b [已隐藏] c",
  );
  expect(redactSecrets("abcd", "ab", "abcd")).toBe("[已隐藏]");
});
