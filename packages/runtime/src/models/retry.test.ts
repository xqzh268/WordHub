import { mkdtemp, rm } from "node:fs/promises";
import http from "node:http";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { createModels } from "@earendil-works/pi-ai";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { budgetedStream, type RunBudget } from "../budget/hard-limit.js";
import { PiAgentHost } from "../host/pi-agent-host.js";
import { generateDraft } from "../novel/draft.js";
import { createRunExecutor } from "../runs/executor.js";
import type {
  ModelConfig,
  ReasoningLevel,
  RuntimeStreamEvent,
} from "../types.js";
import { customConfig, customPiProvider } from "./providers.js";

type Handler = (
  attempt: number,
  response: http.ServerResponse,
  request: http.IncomingMessage,
) => void;

let handler: Handler;
let requests: Array<{ url?: string; body: Record<string, unknown> }>;
let server: http.Server;
let origin: string;
beforeEach(async () => {
  requests = [];
  server = http.createServer((request, response) => {
    let raw = "";
    request.on("data", (chunk: Buffer) => (raw += chunk.toString()));
    request.on("end", () => {
      requests.push({
        url: request.url,
        body: raw ? (JSON.parse(raw) as Record<string, unknown>) : {},
      });
      handler(requests.length, response, request);
    });
  });
  await new Promise<void>((resolve) =>
    server.listen(0, "127.0.0.1", () => resolve()),
  );
  origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterEach(async () => {
  server.closeAllConnections();
  await new Promise((resolve) => server.close(resolve));
});

const reject = (
  response: http.ServerResponse,
  status: number,
  retryAfterMs: number,
) => {
  response.writeHead(status, {
    "content-type": "application/json",
    "retry-after-ms": String(retryAfterMs),
  });
  response.end(JSON.stringify({ error: { message: "slow down" } }));
};
const succeed = (response: http.ServerResponse) => {
  response.writeHead(200, { "content-type": "text/event-stream" });
  const events = [
    {
      type: "message_start",
      message: {
        id: "msg_1",
        type: "message",
        role: "assistant",
        model: "claude-haiku-5-5",
        content: [],
        usage: { input_tokens: 3, output_tokens: 1 },
      },
    },
    {
      type: "content_block_start",
      index: 0,
      content_block: { type: "text", text: "" },
    },
    {
      type: "content_block_delta",
      index: 0,
      delta: { type: "text_delta", text: "完成" },
    },
    { type: "content_block_stop", index: 0 },
    {
      type: "message_delta",
      delta: { stop_reason: "end_turn" },
      usage: { output_tokens: 2 },
    },
    { type: "message_stop" },
  ];
  for (const event of events)
    response.write(`event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`);
  response.end();
};

function fixture() {
  const provider = customConfig({
    id: "relay",
    label: "中转",
    baseUrl: `${origin}/v1`,
    api: "anthropic-messages",
    models: [{ id: "claude-haiku-5-5", reasoning: true }],
  });
  const config: ModelConfig = {
    schemaVersion: 1,
    defaults: { provider: "relay", id: "claude-haiku-5-5", reasoning: "off" },
    providers: [provider],
  };
  const models = createModels();
  models.setProvider(customPiProvider(provider));
  const reserve = vi.fn<RunBudget["reserve"]>((_input, _rate, maxTokens) => ({
    maxTokens,
    amount: 1000,
    settle: vi.fn(),
    stop: vi.fn(),
  }));
  const budgeted = budgetedStream(models, config, { reserve });
  const host = (
    options: Partial<ConstructorParameters<typeof PiAgentHost>[0]> = {},
  ) =>
    new PiAgentHost({
      models,
      model: models.getModel("relay", "claude-haiku-5-5")!,
      reasoning: "off" as ReasoningLevel,
      systemPrompt: "测试",
      getApiKey: () => "unit-test",
      emit: () => {},
      ...options,
    });
  return { models, reserve, budgeted, host };
}

describe("自定义 Anthropic 服务商的实际请求", () => {
  it("claude-haiku-5-5 开启思考走自适应思考与 effort，不带 budget_tokens", async () => {
    handler = (_attempt, response) => succeed(response);
    await fixture().host({ reasoning: "medium" }).prompt("你好");
    expect(requests).toHaveLength(1);
    expect(requests[0]?.url).toMatch(/^\/v1\/messages(?:\?|$)/u);
    const body = requests[0]!.body;
    expect(body.thinking).toMatchObject({ type: "adaptive" });
    expect(body.output_config).toEqual({ effort: "medium" });
    expect(JSON.stringify(body)).not.toContain("budget_tokens");
  });
});

describe("限流重试", () => {
  it("429 后重试成功；重试次数为 0 时直接失败", async () => {
    handler = (attempt, response) =>
      attempt < 3 ? reject(response, 429, 1) : succeed(response);
    await fixture().host().prompt("你好");
    expect(requests).toHaveLength(3);

    requests = [];
    await expect(
      fixture().host({ maxRetries: 0 }).prompt("你好"),
    ).rejects.toThrow("429");
    expect(requests).toHaveLength(1);
  });

  it("启用预算时 429 在同一笔预留内重试，5xx 仍只发一次", async () => {
    handler = (attempt, response) =>
      attempt < 3 ? reject(response, 429, 1) : succeed(response);
    const first = fixture();
    await first.host({ streamFn: first.budgeted }).prompt("你好");
    expect(requests).toHaveLength(3);
    expect(first.reserve).toHaveBeenCalledTimes(1);

    requests = [];
    handler = (_attempt, response) => reject(response, 500, 1);
    const second = fixture();
    await expect(
      second.host({ streamFn: second.budgeted }).prompt("你好"),
    ).rejects.toThrow("500");
    expect(requests).toHaveLength(1);
  });

  it("预算内 429 次数用尽后报告服务商的错误", async () => {
    handler = (_attempt, response) => reject(response, 429, 1);
    const { host, budgeted, reserve } = fixture();
    await expect(
      host({ streamFn: budgeted, maxRetries: 2 }).prompt("你好"),
    ).rejects.toThrow("slow down");
    expect(requests).toHaveLength(3);
    expect(reserve).toHaveBeenCalledTimes(1);
  });

  it.each(["普通", "预算"])("%s调用在退避等待中可以立即取消", async (kind) => {
    const { host, budgeted } = fixture();
    const agent = host(kind === "预算" ? { streamFn: budgeted } : {});
    handler = (_attempt, response) => {
      reject(response, 429, 30_000);
      setTimeout(() => agent.abort(), 50);
    };
    const startedAt = Date.now();
    await expect(agent.prompt("你好")).rejects.toMatchObject({ aborted: true });
    expect(Date.now() - startedAt).toBeLessThan(5_000);
    expect(requests).toHaveLength(1);
  });

  it("纲领草稿同样重试限流", async () => {
    handler = (attempt, response) =>
      attempt === 1 ? reject(response, 429, 1) : succeed(response);
    const { models } = fixture();
    process.env.RELAY_API_KEY = "unit-test";
    try {
      // 固定回复不是合法草稿，只关心 429 后请求是否重发
      await expect(
        generateDraft({
          models,
          model: models.getModel("relay", "claude-haiku-5-5")!,
          reasoning: "off",
          answers: {} as Parameters<typeof generateDraft>[0]["answers"],
          retries: 0,
        }),
      ).rejects.toThrow("模型输出");
    } finally {
      delete process.env.RELAY_API_KEY;
    }
    expect(requests).toHaveLength(2);
  });
});

it("上下文超限不按限流或断流重试", async () => {
  handler = (_attempt, response) => {
    response.writeHead(400, { "content-type": "application/json" });
    response.end(
      JSON.stringify({
        type: "error",
        error: {
          type: "invalid_request_error",
          message: "prompt is too long: 70000 tokens > 64000 maximum",
        },
      }),
    );
  };
  await expect(
    fixture()
      .host({
        compaction: {
          compactAt: 38_400,
          inputLimit: 51_200,
          contextWindow: 64_000,
        },
      })
      .prompt("你好"),
  ).rejects.toThrow("装不下这次任务");
  expect(requests).toHaveLength(1);
});

/** 开始回答、输出一段正文后直接断开连接。 */
const breakMidStream = (response: http.ServerResponse, text: string) => {
  response.writeHead(200, { "content-type": "text/event-stream" });
  const events = [
    {
      type: "message_start",
      message: {
        id: "msg_broken",
        type: "message",
        role: "assistant",
        model: "claude-haiku-5-5",
        content: [],
        usage: { input_tokens: 3, output_tokens: 1 },
      },
    },
    {
      type: "content_block_start",
      index: 0,
      content_block: { type: "text", text: "" },
    },
    {
      type: "content_block_delta",
      index: 0,
      delta: { type: "text_delta", text },
    },
  ];
  for (const event of events)
    response.write(`event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`);
  setTimeout(() => response.destroy(), 30);
};

describe("回答中途断流", () => {
  /** 按事件还原界面上看到的正文。 */
  const watch = () => {
    const seen = { text: "", retries: [] as RuntimeStreamEvent[] };
    const emit = (event: RuntimeStreamEvent) => {
      if (event.type === "text_delta") seen.text += event.delta;
      if (event.type === "stream_retry") {
        seen.retries.push(event);
        if (event.discardedText > 0)
          seen.text = seen.text.slice(0, -event.discardedText);
      }
    };
    return { seen, emit };
  };

  it.each(["普通", "预算"])(
    "%s调用丢弃半截回答后重发，正文与历史都不重复",
    async (kind) => {
      handler = (attempt, response) =>
        attempt < 3 ? breakMidStream(response, "半截") : succeed(response);
      const { seen, emit } = watch();
      const { host, budgeted } = fixture();
      const agent = host({
        emit,
        streamRetryDelayMs: 1,
        ...(kind === "预算" ? { streamFn: budgeted } : {}),
      });
      await agent.prompt("你好");
      expect(requests).toHaveLength(3);
      expect(seen.text).toBe("完成");
      expect(seen.retries).toMatchObject([
        { attempt: 1, discardedText: 2 },
        { attempt: 2, discardedText: 2 },
      ]);
      // 重发的请求与第一次相同，不夹带断掉的那半截
      expect(requests[2]?.body.messages).toEqual(requests[0]?.body.messages);
    },
  );

  it("一直断流时重发 3 次后报错", async () => {
    handler = (_attempt, response) => breakMidStream(response, "半截");
    const { seen, emit } = watch();
    await expect(
      fixture().host({ emit, streamRetryDelayMs: 1 }).prompt("你好"),
    ).rejects.toThrow();
    expect(requests).toHaveLength(4);
    expect(seen.retries).toHaveLength(3);
  });

  it("重试次数为 0 时不重发", async () => {
    handler = (_attempt, response) => breakMidStream(response, "半截");
    await expect(
      fixture().host({ maxRetries: 0 }).prompt("你好"),
    ).rejects.toThrow();
    expect(requests).toHaveLength(1);
  });

  it("等待重发时可以立即取消", async () => {
    handler = (_attempt, response) => breakMidStream(response, "半截");
    const agent: PiAgentHost = fixture().host({
      streamRetryDelayMs: 30_000,
      emit: (event) => {
        if (event.type === "stream_retry") setTimeout(() => agent.abort(), 20);
      },
    });
    const startedAt = Date.now();
    await expect(agent.prompt("你好")).rejects.toMatchObject({ aborted: true });
    expect(Date.now() - startedAt).toBeLessThan(5_000);
    expect(requests).toHaveLength(1);
  });
});

it("后台进程接通探测与余额，使用已保存密钥且不泄露；连接测试不重试", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "wordhub-endpoints-"));
  const key = "relay_secret_abcdef";
  const seen: Array<string | undefined> = [];
  handler = (_attempt, response, request) => {
    seen.push(
      request.headers.authorization ??
        (request.headers["x-api-key"] as string | undefined),
    );
    if (request.url === "/v1/usage") {
      response.end(JSON.stringify({ remaining: 5, unit: "USD" }));
      return;
    }
    response.writeHead(429, { "content-type": "application/json" });
    response.end(JSON.stringify({ error: { message: `limit for ${key}` } }));
  };
  const messages: Array<Record<string, unknown>> = [];
  const executor = createRunExecutor({
    storageRoot: path.join(root, "store"),
    workspaceRoot: process.cwd(),
    post: (message) => messages.push(message),
  });
  try {
    await executor.ready;
    const call = async (
      request: Record<string, unknown> & { type: string },
    ) => {
      const requestId = `r${messages.length}-${request.type}`;
      await executor.handle({ ...request, requestId } as Parameters<
        typeof executor.handle
      >[0]);
      return messages.find((message) => message.requestId === requestId);
    };
    await executor.handle({ type: "credentials.sync", keys: { relay: key } });
    await call({
      type: "settings.addProvider",
      custom: {
        id: "relay",
        label: "中转",
        baseUrl: `${origin}/v1`,
        api: "anthropic-messages",
        models: [{ id: "claude-haiku-5-5" }],
      },
    });
    expect(
      await call({ type: "settings.providerBalance", provider: "relay" }),
    ).toMatchObject({
      ok: true,
      result: { supported: true, remaining: 5, unit: "USD" },
    });
    const probe = await call({
      type: "settings.probeEndpoint",
      baseUrl: `${origin}/v1`,
      model: "claude-haiku-5-5",
      provider: "relay",
    });
    expect(probe).toMatchObject({
      ok: true,
      result: {
        results: [
          { status: "failed" },
          { status: "failed" },
          { status: "failed" },
        ],
      },
    });
    expect(seen).toEqual([
      `Bearer ${key}`,
      `Bearer ${key}`,
      `Bearer ${key}`,
      key,
    ]);
    requests = [];
    const tested = await call({
      type: "settings.testConnection",
      provider: "relay",
    });
    expect(tested).toMatchObject({ result: { ok: false } });
    expect(requests).toHaveLength(1);
    expect(JSON.stringify(messages)).not.toContain(key);
  } finally {
    executor.close();
    await rm(root, { recursive: true, force: true });
  }
});
