import type { AgentMessage } from "@earendil-works/pi-agent-core";
import {
  type AssistantMessage,
  createModels,
  type Context,
} from "@earendil-works/pi-ai";
import {
  fauxAssistantMessage,
  fauxProvider,
  fauxText,
  fauxThinking,
  fauxToolCall,
} from "@earendil-works/pi-ai/providers/faux";
import { Type } from "typebox";
import { describe, expect, it } from "vitest";
import type { RuntimeStreamEvent } from "../types.js";
import {
  buildHandoff,
  clipFreshResult,
  clipTokens,
  collectWrites,
  estimateNextInput,
  estimateTextTokens,
  fallbackRecord,
  HANDOFF_PREFIX,
  initialMessages,
  isHandoff,
  overflowMessage,
  SUMMARY_INSTRUCTION,
} from "./compaction.js";
import { PiAgentHost, type PiAgentHostOptions } from "./pi-agent-host.js";

const user = (content: string): AgentMessage => ({
  role: "user",
  content,
  timestamp: 1,
});
const assistant = (
  content: AssistantMessage["content"],
  usage: Partial<AssistantMessage["usage"]> = {},
): AssistantMessage => {
  const message = fauxAssistantMessage(content, { stopReason: "toolUse" });
  return { ...message, usage: { ...message.usage, ...usage } };
};
const result = (
  toolCallId: string,
  toolName: string,
  text: string,
  extra: { isError?: boolean; details?: Record<string, string | boolean> } = {},
): AgentMessage => ({
  role: "toolResult",
  toolCallId,
  toolName,
  content: [{ type: "text", text }],
  details: extra.details ?? {},
  isError: extra.isError ?? false,
  timestamp: 1,
});
const logical = (name: string) => name.replace("_", ".");

describe("压缩用的纯函数", () => {
  it("中日韩字符与全角标点每个 1 token，其余每 2 字符 1 token", () => {
    expect(estimateTextTokens("长安夜，")).toBe(4);
    expect(estimateTextTokens("abcdef")).toBe(3);
    expect(estimateTextTokens("长安abcd")).toBe(4);
    expect(clipTokens("长安夜行", 2)).toBe("长安");
    expect(clipTokens("abcdefgh", 2)).toBe("abcd");
  });

  it("以最近一次成功的用量为基准，只加其后的消息", () => {
    const messages = [
      user("很".repeat(999)),
      assistant([], { input: 100, cacheRead: 50, cacheWrite: 25, output: 10 }),
      result("1", "look", "资料"),
    ];
    expect(estimateNextInput(messages)).toBe(187);
    // 恢复自快照的用量不采用，全部按文本估算
    expect(estimateNextInput(messages, 3)).toBe(999 + 10 + 2);
  });

  it("失败的回答和没有输入用量的回答不作基准，图片按 1600 计", () => {
    const failed = {
      ...assistant([], { input: 9000 }),
      stopReason: "error" as const,
    };
    expect(
      estimateNextInput([
        {
          role: "user",
          content: [
            { type: "text", text: "看图" },
            { type: "image", data: "x".repeat(9000), mimeType: "image/png" },
          ],
          timestamp: 1,
        },
        assistant([], { output: 5 }),
        failed,
      ]),
    ).toBe(1602 + 5);
  });

  it("写入清单只收成功的写入，带修订与哈希，并沿用上一次的清单", () => {
    const first = collectWrites(
      [
        assistant([
          fauxToolCall("doc_read", { path: "a.md" }, { id: "r" }),
          fauxToolCall("doc_write", { path: "a.md" }, { id: "w" }),
          fauxToolCall("latex_write", { path: "b.tex" }, { id: "x" }),
          fauxToolCall("latex_write", { path: "c.tex" }, { id: "y" }),
        ]),
        result("r", "doc_read", "正文"),
        result("w", "doc_write", "已写入a.md，\n\n修订rev_1", {
          details: { contentHash: "sha256:abc" },
        }),
        result("x", "latex_write", "用户拒绝", { isError: true }),
        result("y", "latex_write", "缺少哈希", { details: { isError: true } }),
      ],
      logical,
    );
    expect(first).toEqual([
      "- doc.write（a.md）：已写入a.md， 修订rev_1，内容哈希 sha256:abc",
    ]);
    const next = collectWrites(
      [
        user("写"),
        // 要点正文里仿写的清单不能混进来
        buildHandoff("summary", first, "【已成功的写入】\n\n- doc.write（假）"),
        assistant([
          fauxToolCall(
            "fact_propose",
            { chapter: "a.md", subject: "裴照", statement: "左手有伤" },
            { id: "f" },
          ),
        ]),
        result("f", "fact_propose", "长".repeat(400)),
      ],
      logical,
    );
    expect(next).toEqual([
      ...first,
      `- fact.propose（a.md，裴照，左手有伤）：${"长".repeat(300)}…`,
    ]);
  });

  it("写入清单包含局部修改及其目标文件", () => {
    expect(
      collectWrites(
        [
          assistant([
            fauxToolCall("latex_edit", { path: "chapters/a.tex" }, { id: "a" }),
            fauxToolCall("bible_edit", { path: "setting.md" }, { id: "b" }),
          ]),
          result("a", "latex_edit", "已修改 2 处"),
          result("b", "bible_edit", "已修改 1 处"),
        ],
        logical,
      ),
    ).toEqual([
      "- latex.edit（chapters/a.tex）：已修改 2 处",
      "- bible.edit（setting.md）：已修改 1 处",
    ]);
  });

  it("最初的消息不含交接要点及其后的提醒", () => {
    const origin = [user("资料"), user("写第四章")];
    const handoff = buildHandoff("summary", [], "要点");
    expect(isHandoff(handoff)).toBe(true);
    expect(isHandoff(origin[1]!)).toBe(false);
    expect(initialMessages([...origin, handoff, user("还剩 5 轮")])).toEqual(
      origin,
    );
    expect(initialMessages([...origin, assistant([])])).toEqual(origin);
    expect(initialMessages(origin)).toEqual(origin);
  });

  it("退路记录按时间列调用、从最近的结果节选，不超过上限", () => {
    const messages: AgentMessage[] = [
      user("写"),
      buildHandoff("summary", [], "更早查到的结论"),
    ];
    for (let index = 0; index < 60; index += 1)
      messages.push(
        assistant([
          fauxToolCall("doc_read", { path: `${index}.md` }, { id: `${index}` }),
        ]),
        result(`${index}`, "doc_read", `第${index}份${"文".repeat(2000)}`, {
          isError: index === 59,
        }),
      );
    const record = fallbackRecord(messages, 1500, logical);
    expect(estimateTextTokens(record)).toBeLessThanOrEqual(1500);
    expect(record).toContain("更早查到的结论");
    expect(record).toContain("次已省略");
    expect(record).toContain('- doc.read {"path":"59.md"}（失败）');
    expect(record.indexOf("58.md")).toBeLessThan(record.indexOf("59.md"));
    expect(record.indexOf("第59份")).toBeLessThan(record.indexOf("第58份"));
    expect(record).not.toContain("第1份");
  });

  it("刚读到的结果放不下时截短并说明，放得下时不动", () => {
    const content = [{ type: "text", text: "长".repeat(5000) }];
    expect(clipFreshResult(content, 5000)).toBeUndefined();
    const clipped = clipFreshResult(content, 1000)!;
    const text = clipped
      .map((block) => ("text" in block ? block.text : ""))
      .join("");
    expect(text).toContain("请缩小范围重新读取");
    expect(estimateTextTokens(text)).toBeLessThanOrEqual(1010);
    // 已经没有空间时仍留一小段，让模型知道读到了什么
    expect(clipFreshResult(content, -500)![0]).toMatchObject({
      text: "长".repeat(200),
    });
  });

  it("超限说明写明窗口大小", () => {
    expect(overflowMessage(64_000)).toContain("（64K）");
    expect(overflowMessage(1_000_000)).toContain("（1M）");
  });
});

type Reply = AssistantMessage | Promise<AssistantMessage>;

/** 按“第几次正常请求”和“第几次要点请求”应答的假模型。 */
function setup(
  reply: (turn: number, context: Context) => Reply,
  options: {
    summary?: (index: number) => Reply;
    host?: Partial<PiAgentHostOptions>;
    resultText?: string;
  } = {},
) {
  const faux = fauxProvider({ provider: "faux", models: [{ id: "m" }] });
  const requests: Context["messages"][] = [];
  const summaries: Context["messages"][] = [];
  const events: RuntimeStreamEvent[] = [];
  const checkpoints: AgentMessage[][] = [];
  faux.setResponses(
    Array.from({ length: 60 }, () => (context: Context) => {
      const messages = structuredClone(context.messages);
      if (JSON.stringify(messages.at(-1)).includes("请把到目前为止的工作")) {
        summaries.push(messages);
        return (
          options.summary?.(summaries.length) ??
          fauxAssistantMessage([
            fauxThinking("整理思路"),
            fauxText(`要点${summaries.length}：已核对 a.py 第 3 行`),
          ])
        );
      }
      requests.push(messages);
      return reply(requests.length, context);
    }),
  );
  const models = createModels();
  models.setProvider(faux.provider);
  const tool = (name: string, text: () => string) => ({
    name,
    label: name,
    description: name,
    parameters: Type.Object({ path: Type.Optional(Type.String()) }),
    execute: async () => ({
      content: [{ type: "text" as const, text: text() }],
      details: {},
    }),
  });
  const host = new PiAgentHost({
    models,
    model: models.getModel("faux", "m")!,
    reasoning: "off",
    systemPrompt: "你是写手",
    maxTurns: 30,
    streamRetryDelayMs: 1,
    compaction: { compactAt: 4000, inputLimit: 51_200, contextWindow: 64_000 },
    tools: [
      tool("look", () => options.resultText ?? "旧资料".repeat(1000)),
      tool("doc.write", () => "已写入a.md，修订rev_1"),
    ],
    onCheckpoint: (messages) => {
      checkpoints.push(structuredClone(messages));
    },
    emit: (event) => {
      events.push(event);
    },
    ...options.host,
  });
  const compacted = () =>
    events.flatMap((event) =>
      event.type === "context_compacted" ? [event] : [],
    );
  const text = () =>
    events
      .flatMap((event) => (event.type === "text_delta" ? [event.delta] : []))
      .join("");
  return {
    host,
    requests,
    summaries,
    events,
    checkpoints,
    compacted,
    text,
  };
}

const call = (name = "look", args = {}) =>
  fauxAssistantMessage([fauxThinking("旧思考"), fauxToolCall(name, args)], {
    stopReason: "toolUse",
  });
const done = () => fauxAssistantMessage("写完了");
const overflow = () =>
  fauxAssistantMessage([], {
    stopReason: "error",
    errorMessage: "400 prompt is too long: 70000 tokens > 64000 maximum",
  });
const roles = (messages: Context["messages"]) =>
  messages.map((message) => message.role);
const origin = [user("【设定】长安"), user("写第四章")];
const count = (messages: unknown, text: string) =>
  JSON.stringify(messages).split(text).length - 1;

describe("运行内压缩", () => {
  it("到阈值压缩一次，之后只发最初的消息与要点", async () => {
    const run = setup((turn) => (turn <= 3 ? call() : done()));
    await run.host.prompt(origin);
    expect(run.compacted()).toHaveLength(1);
    expect(run.compacted()[0]).toMatchObject({
      reason: "threshold",
      method: "summary",
    });
    const event = run.compacted()[0]!;
    expect(event.beforeTokens).toBeGreaterThanOrEqual(4000);
    expect(event.afterTokens).toBeLessThan(1000);
    expect(event.summary).toContain("已核对 a.py 第 3 行");
    expect(event.summary).not.toContain(HANDOFF_PREFIX);

    // 要点请求 = 上一次请求的前文原样 + 本轮结果 + 一条指令
    const [summary] = run.summaries;
    const index = run.requests.findIndex((messages) =>
      JSON.stringify(messages).includes(HANDOFF_PREFIX),
    );
    const before = run.requests[index - 1]!;
    expect(summary!.slice(0, before.length)).toEqual(before);
    expect(JSON.stringify(summary!.at(-1))).toContain(
      JSON.stringify(SUMMARY_INSTRUCTION).slice(1, -1),
    );

    const after = run.requests[index]!;
    expect(roles(after)).toEqual(["system", "user", "user", "user"]);
    expect(after.slice(0, 3)).toEqual(run.requests[0]);
    expect(count(after, "旧资料")).toBe(0);
    expect(count(after, "旧思考")).toBe(0);
    expect(count(after, "整理思路")).toBe(0);
    // 压缩后的消息已写入快照
    expect(
      run.checkpoints.some((messages) => isHandoff(messages.at(-1)!)),
    ).toBe(true);
  });

  it("要点的正文与思考不进入答复，用量照常计入", async () => {
    const run = setup((turn) => (turn <= 3 ? call() : done()));
    await run.host.prompt(origin);
    expect(run.text()).toBe("写完了");
    expect(
      run.events.filter(
        (event) =>
          event.type === "reasoning_delta" && event.delta.includes("整理"),
      ),
    ).toEqual([]);
    expect(run.events.filter((event) => event.type === "usage")).toHaveLength(
      run.requests.length + run.summaries.length,
    );
  });

  it("多次压缩用新要点取代旧要点，写入清单累计", async () => {
    const run = setup((turn) =>
      turn === 1
        ? call("doc_write", { path: "a.md" })
        : turn <= 10
          ? call()
          : done(),
    );
    await run.host.prompt(origin);
    expect(run.compacted().length).toBeGreaterThanOrEqual(2);
    // 旧要点在下一次要点请求里可见，之后只留新的
    expect(count(run.summaries[1], "要点1：")).toBe(1);
    const last = run.requests.at(-1)!;
    expect(count(last, HANDOFF_PREFIX)).toBe(1);
    expect(count(last, "要点1：")).toBe(0);
    expect(count(last, "- doc.write（a.md）：已写入a.md，修订rev_1")).toBe(1);
  });

  it.each([
    [
      "请求出错",
      () =>
        fauxAssistantMessage([], {
          stopReason: "error" as const,
          errorMessage: "500 boom",
        }),
    ],
    ["只返回工具调用", () => call("doc_write", { path: "b.md" })],
    ["空文本", () => fauxAssistantMessage("  ")],
  ])("要点%s时改用操作记录继续", async (_name, summary) => {
    const run = setup((turn) => (turn <= 3 ? call() : done()), { summary });
    await run.host.prompt(origin);
    expect(run.compacted()).toMatchObject([
      { reason: "threshold", method: "fallback" },
    ]);
    expect(run.compacted()[0]!.summary).toContain("做过的工具调用");
    expect(run.text()).toBe("写完了");
    // 要点请求里的工具调用没有执行，也不会进入清单
    expect(
      run.events.filter(
        (event) =>
          event.type === "tool_started" && event.toolName === "doc.write",
      ),
    ).toEqual([]);
    expect(run.compacted()[0]!.summary).not.toContain("b.md");
  });

  it("压缩后仍超过阈值时不会反复压缩", async () => {
    const run = setup((turn) => (turn <= 6 ? call() : done()), {
      summary: () => fauxAssistantMessage("长".repeat(20_000)),
      resultText: "短",
      host: {
        compaction: {
          compactAt: 60,
          inputLimit: 51_200,
          contextWindow: 64_000,
        },
      },
    });
    await run.host.prompt(origin);
    expect(run.compacted()).toHaveLength(1);
    expect(run.text()).toBe("写完了");
  });

  it("服务商报超限时直接用操作记录恢复，不再请求要点", async () => {
    const run = setup((turn) =>
      turn === 1 ? call() : turn === 2 ? overflow() : done(),
    );
    await run.host.prompt(origin);
    expect(run.summaries).toHaveLength(0);
    expect(run.compacted()).toMatchObject([
      { reason: "overflow", method: "fallback" },
    ]);
    expect(roles(run.requests[2]!)).toEqual(["system", "user", "user", "user"]);
    expect(run.text()).toBe("写完了");
  });

  it("恢复后再次超限报出窗口大小；首次请求就超限时不压缩", async () => {
    const again = setup((turn) => (turn === 1 ? call() : overflow()));
    await expect(again.host.prompt(origin)).rejects.toThrow(
      "模型的上下文窗口（64K）装不下这次任务",
    );
    expect(again.requests).toHaveLength(3);
    expect(again.compacted()).toHaveLength(1);

    const first = setup(overflow);
    await expect(first.host.prompt(origin)).rejects.toThrow("装不下这次任务");
    expect(first.requests).toHaveLength(1);
    expect(first.compacted()).toHaveLength(0);
  });

  it("恢复成功后隔几轮又超限，可以再恢复", async () => {
    const run = setup((turn) =>
      turn === 2 || turn === 4 ? overflow() : turn < 5 ? call() : done(),
    );
    await run.host.prompt(origin);
    expect(run.compacted().map((event) => event.reason)).toEqual([
      "overflow",
      "overflow",
    ]);
  });

  it("不启用压缩时按原样报服务商的错误", async () => {
    const run = setup((turn) => (turn === 1 ? call() : overflow()), {
      host: { compaction: undefined },
    });
    await expect(run.host.prompt(origin)).rejects.toThrow("prompt is too long");
    expect(run.compacted()).toHaveLength(0);
  });

  it("要点请求进行中可以立即取消", async () => {
    const run = setup(() => call(), {
      summary: async () => {
        setTimeout(() => run.host.abort(), 10);
        await new Promise((resolve) => setTimeout(resolve, 50));
        return fauxAssistantMessage("迟到的要点");
      },
    });
    await expect(run.host.prompt(origin)).rejects.toMatchObject({
      aborted: true,
    });
    expect(run.summaries).toHaveLength(1);
    expect(run.compacted()).toHaveLength(0);
    expect(run.requests.length).toBeLessThan(5);
  });

  it("轮数跨压缩累计，达到上限时不再压缩", async () => {
    const run = setup(() => call(), { host: { maxTurns: 12 } });
    await expect(run.host.prompt(origin)).rejects.toThrow("最大工具轮数");
    expect(run.requests).toHaveLength(12);
    expect(run.compacted().length).toBeGreaterThanOrEqual(2);
    // 剩 5 轮起，每次请求里恰好有一条提醒，压缩后剩余轮数随之更新
    expect(run.requests.map((messages) => count(messages, "还剩"))).toEqual([
      0, 0, 0, 0, 0, 0, 0, 1, 1, 1, 1, 1,
    ]);
    const limited = setup(() => call(), { host: { maxTurns: 3 } });
    await expect(limited.host.prompt(origin)).rejects.toThrow("最大工具轮数");
    expect(limited.summaries).toHaveLength(0);
  });

  it("提醒与压缩落在同一轮时不丢也不重复", async () => {
    // 第 7 轮产生提醒，阈值恰好也在这一轮达到
    const run = setup(
      (turn) => (turn <= 7 ? call(turn === 7 ? "look" : "doc_write") : done()),
      { resultText: "旧".repeat(5000), host: { maxTurns: 12 } },
    );
    await run.host.prompt(origin);
    expect(run.compacted()).toHaveLength(1);
    expect(count(run.requests[7], "还剩 5 轮")).toBe(1);
    expect(roles(run.requests[7]!).slice(-2)).toEqual(["user", "user"]);
  });

  it("压缩后的请求断流仍会重发，断流不占轮数", async () => {
    const broken = () =>
      fauxAssistantMessage("半截", {
        stopReason: "error",
        errorMessage: "terminated",
      });
    const run = setup(
      (turn, context) =>
        turn === 2
          ? broken()
          : JSON.stringify(context.messages).includes(HANDOFF_PREFIX)
            ? done()
            : call(),
      { host: { maxTurns: 4 } },
    );
    await run.host.prompt(origin);
    const retries = run.events.filter((event) => event.type === "stream_retry");
    expect(retries).toHaveLength(1);
    expect(run.compacted()).toHaveLength(1);
    expect(run.text().replaceAll("半截", "")).toBe("写完了");

    let failed = false;
    const after = setup((_turn, context) => {
      if (!JSON.stringify(context.messages).includes(HANDOFF_PREFIX))
        return call();
      if (failed) return done();
      failed = true;
      return broken();
    });
    await after.host.prompt(origin);
    expect(
      after.events.filter((event) => event.type === "stream_retry"),
    ).toHaveLength(1);
    expect(after.requests.at(-1)).toEqual(after.requests.at(-2));
  });
});

describe("从压缩后的快照恢复", () => {
  it("刚压缩完就中断时直接继续", async () => {
    const run = setup(done);
    await run.host.resume([...origin, buildHandoff("summary", [], "要点")]);
    expect(run.requests).toHaveLength(1);
    expect(run.text()).toBe("写完了");
  });

  it("压缩后有待审批的写入：重放工具后继续，再次压缩仍认得最初的消息", async () => {
    const handoff = buildHandoff(
      "summary",
      ["- doc.write（z.md）：旧"],
      "要点0",
    );
    const snapshot = [
      ...origin,
      handoff,
      assistant([fauxToolCall("doc_write", { path: "a.md" }, { id: "p" })]),
    ];
    const run = setup((turn) => (turn <= 3 ? call() : done()));
    await run.host.resume(structuredClone(snapshot));
    expect(run.events[0]).toMatchObject({
      type: "tool_started",
      toolName: "doc.write",
    });
    expect(run.compacted()).toHaveLength(1);
    const last = run.requests.at(-1)!;
    expect(count(last, "写第四章")).toBe(1);
    expect(count(last, HANDOFF_PREFIX)).toBe(1);
    expect(count(last, "要点0")).toBe(0);
    expect(count(last, "- doc.write（z.md）：旧")).toBe(1);
    expect(count(last, "- doc.write（a.md）：已写入a.md")).toBe(1);
  });

  it("恢复时已超过阈值则先压缩再请求", async () => {
    const run = setup(done);
    await run.host.resume([
      ...origin,
      assistant([fauxToolCall("look", {}, { id: "1" })], { input: 1 }),
      result("1", "look", "旧".repeat(5000)),
    ]);
    expect(run.compacted()).toHaveLength(1);
    expect(run.requests).toHaveLength(1);
    expect(count(run.requests[0], "旧旧")).toBe(0);
  });
});

it("一轮并行读多个大文件时，后面的结果截短，给要点留出空间", async () => {
  const run = setup(
    (turn) =>
      turn === 1
        ? fauxAssistantMessage(
            ["a", "b", "c", "d"].map((path) => fauxToolCall("look", { path })),
            { stopReason: "toolUse" },
          )
        : done(),
    {
      resultText: "长".repeat(4000),
      host: {
        compaction: {
          compactAt: 6000,
          inputLimit: 10_000,
          contextWindow: 14_000,
        },
      },
    },
  );
  await run.host.prompt(origin);
  const results = run.summaries[0]!.flatMap((message) =>
    message.role === "toolResult" ? [JSON.stringify(message.content)] : [],
  );
  expect(results).toHaveLength(4);
  expect(results.map((text) => text.includes("结果过长"))).toEqual([
    false,
    false,
    true,
    true,
  ]);
  expect(run.compacted()[0]!.beforeTokens).toBeLessThan(11_000);
  expect(run.compacted()[0]!.method).toBe("summary");
  expect(run.text()).toBe("写完了");
});
