import { mkdtemp } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { createModels } from "@earendil-works/pi-ai";
import {
  fauxAssistantMessage,
  fauxProvider,
  type FauxResponseFactory,
} from "@earendil-works/pi-ai/providers/faux";
import type { SessionSummaryMessage } from "@wordhub/contracts";
import { projectChat, WordHubStore } from "@wordhub/store";
import { describe, expect, it } from "vitest";
import { saveProjectPrefs } from "../../projects/prefs.js";
import { selectSessionHistory } from "../history.js";
import type { RequestModel } from "../../models/request.js";
import { createSessionSummaries } from "./service.js";
import { SUMMARY_FAILED, SUMMARY_UPDATED } from "./state.js";

type Reply = string | (() => string | Promise<string>);

const constraint = (text: string, quote: string, turn: number) => ({
  kind: "constraint",
  text,
  quote,
  turn,
});
const output = (add: unknown[] = [], extra: Record<string, unknown> = {}) =>
  JSON.stringify({ add, close: [], ...extra });

function gate() {
  let open!: () => void;
  const opened = new Promise<void>((resolve) => {
    open = resolve;
  });
  return { open, opened };
}

async function until(check: () => boolean | Promise<boolean>) {
  const deadline = Date.now() + 10_000;
  while (!(await check())) {
    if (Date.now() > deadline) throw new Error("等待超时");
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}

async function setup(
  replies: Reply[],
  options: { priceKnown?: boolean; resolveError?: string } = {},
) {
  const root = await mkdtemp(path.join(os.tmpdir(), "wordhub-summary-"));
  const folder = path.join(root, "长安夜");
  const store = new WordHubStore(path.join(root, "store"));
  const project = store.createProject({
    id: "p1",
    name: "长安夜",
    folderPath: folder,
  });
  for (const id of ["s1", "s2"])
    store.createSession({ projectId: "p1", id, title: id });

  const prompts: string[] = [];
  const signals: Array<AbortSignal | undefined> = [];
  const faux = fauxProvider({
    provider: "deepseek",
    models: [{ id: "deepseek-flash" }],
  });
  faux.setResponses(
    replies.map(
      (reply): FauxResponseFactory =>
        async (context, request) => {
          prompts.push(JSON.stringify(context.messages));
          signals.push(request?.signal);
          return fauxAssistantMessage(
            typeof reply === "string" ? reply : await reply(),
            { stopReason: "stop" },
          );
        },
    ),
  );
  const models = createModels();
  models.setProvider(faux.provider);
  const posts: SessionSummaryMessage[] = [];
  const state = { resolveError: options.resolveError };
  const summaries = createSessionSummaries({
    projects: { recent: () => [project], store: async () => store },
    resolveModel: async (): Promise<RequestModel> => {
      if (state.resolveError) throw new Error(state.resolveError);
      return {
        models: {
          // 假服务商不计费，这里固定每次 0.01 美元。
          completeSimple: async (...args) => {
            const reply = await models.completeSimple(...args);
            const cost = { ...reply.usage.cost, total: 0.01 };
            return { ...reply, usage: { ...reply.usage, cost } };
          },
        },
        model: faux.getModel(),
        reasoning: "off",
        priceKnown: options.priceKnown ?? true,
      };
    },
    redactError: (text) => text.replaceAll("SECRET", "[已隐藏]"),
    post: (message) => posts.push(message),
  });

  let count = 0;
  const chat = (user: string, sessionId = "s1") => {
    count += 1;
    const base = {
      schemaVersion: 1 as const,
      projectId: "p1",
      sessionId,
      runId: `run_${count}`,
      occurredAt: new Date().toISOString(),
      visibility: "room" as const,
    };
    store.appendEvent({
      ...base,
      type: "chat.user_message",
      actor: { type: "user", id: "user" },
      payload: { text: user },
    });
    store.appendEvent({
      ...base,
      type: "run.finished",
      actor: { type: "agent", id: "planner" },
      payload: { ok: true, text: "好的。" },
    });
  };
  const chats = (number: number, sessionId = "s1") => {
    for (let index = 0; index < number; index += 1)
      chat(`普通提问${count + 1}`, sessionId);
  };
  const idle = () =>
    until(() => ["ready", "failed"].includes(posts.at(-1)?.status ?? ""));
  const eventsOf = (type: string, sessionId = "s1") =>
    store.listEvents("p1", sessionId).filter((event) => event.type === type);
  return {
    folder,
    store,
    prompts,
    signals,
    posts,
    summaries,
    state,
    chat,
    chats,
    idle,
    eventsOf,
    after: (sessionId = "s1") => summaries.afterTurn("p1", sessionId),
    view: (sessionId = "s1") => summaries.view("p1", sessionId),
  };
}

const RULE = constraint("不用感叹号", "以后不要用感叹号", 1);

describe("会话摘要调度", () => {
  it("有轮次放不下时才整理，写入事件、用量与费用，并推送状态", async () => {
    const f = await setup([output([RULE], { progress: "写到第二章" })]);
    f.chat("以后不要用感叹号");
    f.chats(5);
    f.after();
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(f.prompts).toHaveLength(0);
    expect(await f.view()).toEqual({ enabled: true, updating: false });

    f.chats(1);
    f.after();
    await f.idle();
    expect(f.posts.map((message) => message.status)).toEqual([
      "updating",
      "ready",
    ]);
    const { summary, updating, error } = await f.view();
    expect({ updating, error }).toEqual({ updating: false, error: undefined });
    expect(summary).toMatchObject({
      coveredTurns: 5,
      totalTurns: 7,
      progress: "写到第二章",
      model: "deepseek-flash",
      entries: [{ id: "K1", text: "不用感叹号", runId: "run_1", turn: 1 }],
    });
    expect(summary!.costUsd).toBeCloseTo(0.01);
    const [event] = f.eventsOf(SUMMARY_UPDATED);
    expect(event).toMatchObject({
      visibility: "internal",
      payload: { rebuilt: false, throughSeq: 10 },
    });
    expect(event!.runId).toMatch(/^summary_/u);
    const db = new DatabaseSync(f.store.dbPath);
    expect(
      db.prepare("SELECT run_id, model, cost_usd FROM usage").all(),
    ).toEqual([
      { run_id: event!.runId, model: "deepseek-flash", cost_usd: 0.01 },
    ]);
    db.close();
    f.store.close();
  });

  it("价格未知时省略费用", async () => {
    const f = await setup([output()], { priceKnown: false });
    f.chats(7);
    f.after();
    await f.idle();
    expect((await f.view()).summary).not.toHaveProperty("costUsd");
    expect(f.eventsOf(SUMMARY_UPDATED)[0]!.payload.usage).toEqual({
      inputTokens: expect.any(Number),
      outputTokens: expect.any(Number),
    });
    f.store.close();
  });

  it("摘要事件不进入聊天、搜索与历史", async () => {
    const f = await setup([output([RULE])]);
    f.chat("以后不要用感叹号");
    f.chats(6);
    const before = f.store.listEvents("p1", "s1");
    f.after();
    await f.idle();
    await f.summaries.setEntry("p1", "s1", "K1", false);
    const after = f.store.listEvents("p1", "s1");
    expect(after.length).toBe(before.length + 2);
    expect(projectChat(after)).toEqual(projectChat(before));
    expect(selectSessionHistory(after, { sessionId: "s1" })).toEqual(
      selectSessionHistory(before, { sessionId: "s1" }),
    );
    expect(f.store.searchEvents("p1", "不用感叹号")).toEqual([]);
    f.store.close();
  });

  it("同一会话串行；进行中又有新轮次时，结束后再判断一次", async () => {
    const hold = gate();
    let running = 0;
    let peak = 0;
    const step = async () => {
      running += 1;
      peak = Math.max(peak, running);
      await hold.opened;
      running -= 1;
      return output();
    };
    const f = await setup([step, step]);
    f.chats(7);
    f.after();
    await until(() => f.prompts.length === 1);
    expect((await f.view()).updating).toBe(true);
    for (let index = 0; index < 7; index += 1) {
      f.chats(1);
      f.after();
    }
    hold.open();
    await until(() => f.eventsOf(SUMMARY_UPDATED).length === 2);
    await f.idle();
    expect(peak).toBe(1);
    expect((await f.view()).summary?.coveredTurns).toBe(12);
    expect(f.prompts).toHaveLength(2);
    f.store.close();
  });

  it("输出不合格重试一次；仍不合格算失败，保留上一版，下一轮再试并清除错误", async () => {
    const f = await setup([
      "抱歉",
      output([RULE]),
      "抱歉",
      "抱歉",
      output([], { progress: "新进展" }),
    ]);
    f.chat("以后不要用感叹号");
    f.chats(6);
    f.after();
    await f.idle();
    expect((await f.view()).summary?.entries).toHaveLength(1);

    f.chats(6);
    f.after();
    await until(() => f.posts.at(-1)?.status === "failed");
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(f.prompts).toHaveLength(4);
    const failed = await f.view();
    expect(failed.error).toContain("格式");
    expect(failed.summary).toMatchObject({ coveredTurns: 5 });
    expect(failed.summary?.entries).toHaveLength(1);

    f.chats(1);
    f.after();
    await until(() => f.posts.at(-1)?.status === "ready");
    const recovered = await f.view();
    expect(recovered.error).toBeUndefined();
    expect(recovered.summary).toMatchObject({
      coveredTurns: 12,
      progress: "新进展",
    });
    expect(recovered.summary?.entries).toHaveLength(1);
    f.store.close();
  });

  it("没有密钥等原因按失败处理，原因抹掉密钥", async () => {
    const f = await setup([output()], {
      resolveError: "deepseek的API密钥未配置 SECRET",
    });
    f.chats(7);
    f.after();
    await f.idle();
    expect(f.posts.at(-1)).toMatchObject({
      status: "failed",
      reason: "deepseek的API密钥未配置 [已隐藏]",
    });
    expect(JSON.stringify(f.eventsOf(SUMMARY_FAILED))).not.toContain("SECRET");
    expect(f.prompts).toHaveLength(0);
    f.store.close();
  });

  it("设置关闭时不整理；模拟运行默认不整理", async () => {
    const f = await setup([output()]);
    f.chats(7);
    f.summaries.afterTurn("p1", "s1", "mock");
    expect(await f.summaries.rebuild("p1", "s1", "mock")).toEqual({
      started: false,
    });
    await saveProjectPrefs(f.folder, { autoSessionSummary: false });
    f.after();
    await new Promise((resolve) => setTimeout(resolve, 80));
    expect(f.prompts).toHaveLength(0);
    expect(f.posts).toHaveLength(0);
    expect((await f.view()).enabled).toBe(false);
    f.store.close();
  });

  it("放不下时分批整理，每批成功即落盘；中途失败保留已完成的部分", async () => {
    const f = await setup([
      output([constraint("甲", "长文开头", 1)]),
      "坏",
      "坏",
    ]);
    for (let index = 0; index < 5; index += 1)
      f.chat(`长文开头${index}${"文".repeat(9000)}`);
    f.after();
    await f.idle();
    const state = await f.view();
    expect(state.error).toBeDefined();
    expect(state.summary?.entries.map((item) => item.text)).toEqual(["甲"]);
    expect(state.summary!.coveredTurns).toBeGreaterThan(0);
    expect(state.summary!.coveredTurns).toBeLessThan(3);
    f.store.close();
  });

  it("各会话互相隔离", async () => {
    const f = await setup([output([RULE])]);
    f.chat("以后不要用感叹号");
    f.chats(6);
    f.chats(2, "s2");
    f.after();
    f.after("s2");
    await f.idle();
    expect(f.prompts).toHaveLength(1);
    expect((await f.view("s2")).summary).toBeUndefined();
    f.store.close();
  });

  it("退出时中止请求，不再写入数据库", async () => {
    const hold = gate();
    const f = await setup([
      async () => {
        await hold.opened;
        return output();
      },
    ]);
    f.chats(7);
    f.after();
    await until(() => f.prompts.length === 1);
    f.summaries.close();
    expect(f.signals[0]?.aborted).toBe(true);
    const count = f.store.listEvents("p1").length;
    hold.open();
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(f.store.listEvents("p1")).toHaveLength(count);
    f.after();
    expect(f.prompts).toHaveLength(1);
    f.store.close();
  });
});

describe("等待整理", () => {
  async function busy() {
    const hold = gate();
    const f = await setup([
      async () => {
        await hold.opened;
        return output();
      },
    ]);
    f.chats(7);
    f.after();
    await until(() => f.prompts.length === 1);
    return { ...f, hold };
  }
  const elapsed = async (task: Promise<void>) => {
    const started = Date.now();
    await task;
    return Date.now() - started;
  };

  it("有缺口且正在整理时等到完成", async () => {
    const f = await busy();
    let done = false;
    const waiting = f.summaries.waitForGap("p1", "s1", 10_000).then(() => {
      done = true;
    });
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(done).toBe(false);
    f.hold.open();
    await waiting;
    expect((await f.view()).summary?.coveredTurns).toBe(5);
    f.store.close();
  });

  it("超过时限、取消或退出时立即放行", async () => {
    const f = await busy();
    expect(await elapsed(f.summaries.waitForGap("p1", "s1", 60))).toBeLessThan(
      5000,
    );
    const cancel = new AbortController();
    const waiting = elapsed(
      f.summaries.waitForGap("p1", "s1", 20_000, cancel.signal),
    );
    setTimeout(() => cancel.abort(), 30);
    expect(await waiting).toBeLessThan(5000);
    const closing = elapsed(f.summaries.waitForGap("p1", "s1", 20_000));
    setTimeout(() => f.summaries.close(), 30);
    expect(await closing).toBeLessThan(5000);
    f.hold.open();
    await new Promise((resolve) => setTimeout(resolve, 30));
    f.store.close();
  });

  it("没有在整理或没有缺口时不等", async () => {
    const f = await setup([]);
    f.chats(7);
    expect(
      await elapsed(f.summaries.waitForGap("p1", "s1", 20_000)),
    ).toBeLessThan(5000);
    f.store.close();
  });
});

describe("查看、更正与重建", () => {
  it("只能作废有效条目、恢复作废条目；整理期间的作废不会被覆盖", async () => {
    const hold = gate();
    const f = await setup([
      output([RULE]),
      async () => {
        await hold.opened;
        return output([constraint("另一条", "普通提问7", 7)]);
      },
    ]);
    f.chat("以后不要用感叹号");
    f.chats(6);
    f.after();
    await f.idle();
    await expect(f.summaries.setEntry("p1", "s1", "K1", true)).rejects.toThrow(
      "只能恢复",
    );
    await expect(f.summaries.setEntry("p1", "s1", "K9", false)).rejects.toThrow(
      "没有这一条",
    );

    f.chats(6);
    f.after();
    await until(() => f.prompts.length === 2);
    const dismissed = await f.summaries.setEntry("p1", "s1", "K1", false);
    expect(dismissed.updating).toBe(true);
    expect(dismissed.summary?.entries[0]?.status).toBe("dismissed");
    await expect(f.summaries.setEntry("p1", "s1", "K1", false)).rejects.toThrow(
      "只能作废",
    );
    hold.open();
    await f.idle();
    const statuses = async () =>
      (await f.view()).summary?.entries.map((item) => [item.id, item.status]);
    expect(await statuses()).toEqual([
      ["K1", "dismissed"],
      ["K2", "active"],
    ]);
    await f.summaries.setEntry("p1", "s1", "K1", true);
    expect((await statuses())?.[0]).toEqual(["K1", "active"]);
    f.store.close();
  });

  it("重建一次性替换：期间旧摘要可用，失败保留旧的，作废的仍然作废，编号不复用", async () => {
    const hold = gate();
    const other = constraint("用第三人称", "全书用第三人称", 2);
    const f = await setup([
      output([RULE, other]),
      "坏",
      "坏",
      async () => {
        await hold.opened;
        return output([RULE, other], { progress: "重建" });
      },
    ]);
    f.chat("以后不要用感叹号");
    f.chat("全书用第三人称");
    f.chats(5);
    f.after();
    await f.idle();
    await f.summaries.setEntry("p1", "s1", "K1", false);
    const old = (await f.view()).summary!;

    expect(await f.summaries.rebuild("p1", "s1")).toEqual({ started: true });
    await until(() => f.posts.at(-1)?.status === "failed");
    expect((await f.view()).summary?.entries).toEqual(old.entries);

    expect(await f.summaries.rebuild("p1", "s1")).toEqual({ started: true });
    await until(() => f.prompts.length === 4);
    expect(await f.summaries.rebuild("p1", "s1")).toEqual({ started: false });
    expect((await f.view()).summary?.entries).toEqual(old.entries);
    expect(f.prompts[3]).toContain("（无）");
    hold.open();
    await f.idle();
    const rebuilt = (await f.view()).summary!;
    expect(
      rebuilt.entries.map((item) => [item.id, item.text, item.status]),
    ).toEqual([
      ["K1", "不用感叹号", "dismissed"],
      ["K3", "用第三人称", "active"],
    ]);
    expect(rebuilt.progress).toBe("重建");
    // 失败的两次请求也计入累计费用。
    expect(rebuilt.costUsd).toBeCloseTo(0.04);
    expect(f.eventsOf(SUMMARY_UPDATED).at(-1)!.payload.rebuilt).toBe(true);
    f.store.close();
  });

  it("返回出处原文并截断；轮次、会话、项目不存在时报错", async () => {
    const f = await setup([]);
    f.chat("长".repeat(30_000));
    const source = await f.summaries.source("p1", "s1", "run_1");
    expect(source).toMatchObject({ turn: 1, assistant: "好的。" });
    expect(source.user).toHaveLength(20_000);
    await expect(f.summaries.source("p1", "s2", "run_1")).rejects.toThrow(
      "找不到",
    );
    await expect(f.summaries.view("p1", "别处")).rejects.toThrow("会话不存在");
    await expect(f.summaries.view("p2", "s1")).rejects.toThrow("项目不存在");
    f.store.close();
  });
});
