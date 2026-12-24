import { mkdtemp } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import {
  DECISION_TEXT_MAX_CHARS,
  type ProjectDecisionsMessage,
  type SummaryEntry,
} from "@wordhub/contracts";
import { projectChat, WordHubStore } from "@wordhub/store";
import { describe, expect, it } from "vitest";
import { selectSessionHistory } from "../context/history.js";
import { pendingTurns, SUMMARY_UPDATED } from "../context/summary/state.js";
import { entry } from "../context/summary/test-events.js";
import { sessionTurns } from "../context/summary/turns.js";
import { createDecisionService } from "./service.js";

const ids = { projectId: "p1", sessionId: "s1" };

async function setup() {
  const root = await mkdtemp(path.join(os.tmpdir(), "wordhub-decisions-"));
  const open = () => new WordHubStore(path.join(root, "store"));
  const store = open();
  const project = store.createProject({
    id: "p1",
    name: "长安夜",
    folderPath: path.join(root, "长安夜"),
  });
  for (const id of ["s1", "s2"])
    store.createSession({ projectId: "p1", id, title: id });
  const posts: ProjectDecisionsMessage[] = [];
  const serve = (target: WordHubStore) =>
    createDecisionService({
      projects: { recent: () => [project], store: async () => target },
      post: (message) => posts.push(message),
    });
  const append = (
    runId: string,
    type: string,
    payload: Record<string, unknown>,
    sessionId = "s1",
  ) =>
    store.appendEvent({
      schemaVersion: 1,
      projectId: "p1",
      sessionId,
      runId,
      type,
      actor: { type: "user", id: "user" },
      occurredAt: new Date().toISOString(),
      visibility: "room",
      payload,
    });
  const summarize = (entries: SummaryEntry[]) =>
    append("summary_1", SUMMARY_UPDATED, {
      entries,
      progress: "",
      coveredTurns: 1,
      throughSeq: 1,
    });
  const service = serve(store);
  const add = (
    text: string,
    extra: Partial<Parameters<typeof service.add>[0]> = {},
  ) => service.add({ ...ids, kind: "decision", text, ...extra });
  const update = (
    id: string,
    changes: Partial<Parameters<typeof service.update>[0]>,
  ) => service.update({ ...ids, id, ...changes });
  return { store, open, serve, service, posts, append, summarize, add, update };
}

describe("新增", () => {
  it("去掉首尾空白，编号递增，撤回的编号不复用，写成功后通知", async () => {
    const f = await setup();
    const first = await f.add("  主角叫裴照\n");
    expect(first).toMatchObject({
      id: "D1",
      decisions: [{ id: "D1", text: "主角叫裴照", status: "active" }],
    });
    expect(first.decisions[0]).not.toHaveProperty("source");
    await f.update("D1", { status: "retired" });
    expect((await f.add("主角叫裴照", { sessionId: "s2" })).id).toBe("D2");
    expect(f.posts).toEqual(
      Array(3).fill({ type: "decisions.changed", projectId: "p1" }),
    );
    const [event] = f.store.listEvents("p1");
    expect(event).toMatchObject({
      type: "decision.added",
      actor: { type: "user" },
      visibility: "internal",
    });
    expect(event!.runId).toMatch(/^decision_/u);
    f.store.close();
  });

  it("并发新增不会得到相同编号，相同内容只成功一条", async () => {
    const f = await setup();
    const added = await Promise.all(
      Array.from({ length: 8 }, (_, index) => f.add(`决定${index}`)),
    );
    expect(new Set(added.map(({ id }) => id)).size).toBe(8);
    const same = await Promise.allSettled([f.add("同一句"), f.add("同一句")]);
    expect(same.map(({ status }) => status)).toEqual(["fulfilled", "rejected"]);
    f.store.close();
  });

  it("内容、类别、项目与会话无效时报错，不写事件", async () => {
    const f = await setup();
    await expect(f.add("  ")).rejects.toThrow("不能为空");
    await expect(
      f.add("长".repeat(DECISION_TEXT_MAX_CHARS + 1)),
    ).rejects.toThrow(`最多 ${DECISION_TEXT_MAX_CHARS} 字`);
    await expect(f.add("甲", { kind: "open" as never })).rejects.toThrow(
      "类别无效",
    );
    await expect(f.add("甲", { projectId: "p2" })).rejects.toThrow(
      "项目不存在",
    );
    await expect(f.add("甲", { sessionId: "s9" })).rejects.toThrow(
      "会话不存在",
    );
    await expect(f.service.list({ projectId: "p2" })).rejects.toThrow(
      "项目不存在",
    );
    expect(f.store.listEvents("p1")).toEqual([]);
    expect(f.posts).toEqual([]);
    await f.add("长".repeat(DECISION_TEXT_MAX_CHARS));
    f.store.close();
  });

  it("与有效决定只差标点、空白或全半角时报出已有的编号", async () => {
    const f = await setup();
    await f.add("每章 3000 字");
    await expect(f.add("每章３０００字。")).rejects.toThrow(
      "已经有同样的决定：D1",
    );
    f.store.close();
  });
});

describe("出处", () => {
  it("由后台取作者原话并截断；还在运行的一轮也可以记", async () => {
    const f = await setup();
    f.append("run_1", "chat.user_message", { text: "原".repeat(500) });
    const { decisions } = await f.add("甲", {
      source: { runId: "run_1", quote: "伪造" } as never,
    });
    expect(decisions[0]!.source).toEqual({
      sessionId: "s1",
      runId: "run_1",
      quote: "原".repeat(300),
    });
    f.store.close();
  });

  it("找不到、在别的会话里、或是工作流子任务的指令时报错", async () => {
    const f = await setup();
    f.append("run_2", "chat.user_message", { text: "别处" }, "s2");
    f.append("run_3", "chat.user_message", {
      text: "任务角色：write",
      workflowId: "flow_1",
    });
    for (const runId of ["run_none", "run_2", "run_3"])
      await expect(f.add("甲", { source: { runId } })).rejects.toThrow(
        "找不到这条作者消息",
      );
    f.store.close();
  });

  it("从摘要升级时取条目的原话、原文与出处", async () => {
    const f = await setup();
    f.summarize([
      entry("K1", "全书第三人称", { quote: "都用第三人称", runId: "run_7" }),
      entry("K2", "待办", { kind: "open" }),
      entry("K3", "旧", { status: "dismissed" }),
      entry("K4", "旧二", { status: "replaced" }),
    ]);
    const { decisions } = await f.add("全书用第三人称写", {
      kind: "constraint",
      source: { runId: "run_7", entryId: "K1" },
    });
    expect(decisions[0]!.source).toEqual({
      sessionId: "s1",
      runId: "run_7",
      quote: "都用第三人称",
      summaryText: "全书第三人称",
    });
    for (const entryId of ["K2", "K3", "K4", "K9"])
      await expect(
        f.add("乙", { source: { runId: "run_1", entryId } }),
      ).rejects.toThrow(/摘要里/u);
    f.store.close();
  });
});

describe("修改", () => {
  it("只写变化的字段，没有变化时不写事件也不通知", async () => {
    const f = await setup();
    await f.add("甲");
    await f.update("D1", { text: " 甲 ", kind: "decision", status: "active" });
    await f.update("D1", {});
    expect(f.store.listEvents("p1")).toHaveLength(1);
    expect(f.posts).toHaveLength(1);
    const { decisions } = await f.update("D1", {
      text: "乙",
      kind: "decision",
    });
    expect(decisions[0]).toMatchObject({ text: "乙", kind: "decision" });
    expect(f.store.listEvents("p1").at(-1)).toMatchObject({
      type: "decision.updated",
      visibility: "internal",
      payload: { id: "D1", text: "乙" },
    });
    expect(f.store.listEvents("p1").at(-1)!.payload).not.toHaveProperty("kind");
    expect(
      (await f.update("D1", { kind: "constraint" })).decisions[0],
    ).toMatchObject({ text: "乙", kind: "constraint" });
    f.store.close();
  });

  it("决定不存在、取值无效时报错", async () => {
    const f = await setup();
    await f.add("甲");
    await expect(f.update("D9", { text: "乙" })).rejects.toThrow(
      "没有这条项目决定：D9",
    );
    await expect(f.update("D1", { text: " " })).rejects.toThrow("不能为空");
    await expect(f.update("D1", { status: "gone" as never })).rejects.toThrow(
      "状态无效",
    );
    await expect(f.update("D1", { kind: "open" as never })).rejects.toThrow(
      "类别无效",
    );
    await expect(
      f.update("D1", { text: "乙", sessionId: "s9" }),
    ).rejects.toThrow("会话不存在");
    f.store.close();
  });

  it("修改或恢复后与另一条有效决定重复时报错，只改标点不算与自己重复", async () => {
    const f = await setup();
    await f.add("甲");
    await f.add("乙");
    await expect(f.update("D2", { text: "甲。" })).rejects.toThrow(
      "已经有同样的决定：D1",
    );
    await f.update("D2", { text: "乙。" });
    await f.update("D1", { status: "retired" });
    await f.update("D2", { text: "甲" });
    await expect(f.update("D1", { status: "active" })).rejects.toThrow(
      "已经有同样的决定：D2",
    );
    const { decisions } = await f.update("D1", {
      status: "active",
      text: "丙",
    });
    expect(decisions[0]).toMatchObject({ text: "丙", status: "active" });
    f.store.close();
  });
});

describe("存储", () => {
  it("重新打开数据库后一致", async () => {
    const f = await setup();
    await f.add("甲");
    await f.add("乙");
    await f.update("D1", { status: "retired" });
    const before = await f.service.list(ids);
    f.store.close();
    const reopened = f.open();
    expect(await f.serve(reopened).list(ids)).toEqual(before);
    reopened.close();
  });

  it("不改变会话，也不进入聊天、对话历史、摘要整理与搜索索引", async () => {
    const f = await setup();
    f.append("run_1", "chat.user_message", { text: "问" });
    f.append("run_1", "run.finished", { ok: true, text: "答" });
    const look = () => {
      const events = f.store.listEvents("p1", "s1");
      return {
        sessions: f.store.listSessions("p1"),
        chat: projectChat(events),
        history: selectSessionHistory(events, { sessionId: "s1" }),
        turns: sessionTurns(events, "s1"),
        pending: pendingTurns(events, "s1"),
        dialogue: f.store.listEventsOfTypes("p1", [
          "chat.user_message",
          "run.finished",
        ]),
      };
    };
    const before = look();
    await f.add("裴照惯用左手");
    await f.update("D1", { text: "裴照惯用右手" });
    expect(look()).toEqual(before);
    expect(f.store.searchEvents("p1", "裴照")).toEqual([]);
    f.store.close();
  });
});
