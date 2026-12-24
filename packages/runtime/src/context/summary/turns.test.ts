import { describe, expect, it } from "vitest";
import { pendingTurns, turnsAfter } from "./state.js";
import { eventLog, SESSION } from "./test-events.js";
import { sessionTurns } from "./turns.js";

describe("会话轮次", () => {
  it("按结束先后编号普通问答与工作流请求，失败的问答、未结束的工作流与子任务不算", () => {
    const log = eventLog();
    log.chat("run_a", "第一问", "第一答");
    log.add("run_bad", "chat.user_message", { text: "会失败" });
    log.add("run_bad", "run.error", { error: "x" });
    log.workflow("flow_1", "写第三章，每节不超过三页");
    log.add("child_1", "run.finished", {
      ok: true,
      text: "子任务报告",
      workflowId: "flow_1",
    });
    for (const path of [
      "chapters\\a.tex",
      "chapters/a.tex",
      ...Array.from({ length: 11 }, (_, index) => `chapters/${index}.tex`),
    ])
      log.add("child_1", "file.updated", { path, workflowId: "flow_1" });
    for (const threadId of ["t1", "t2", "t3"])
      log.add("child_1", "challenge.raise", { threadId, workflowId: "flow_1" });
    log.add("child_1", "challenge.resolved", {
      threadId: "t1",
      workflowId: "flow_1",
    });
    log.add("flow_1", "escalation.resolved", { threadId: "t2" });
    log.chat("run_b", "中途插问", "插答");
    log.add("flow_1", "workflow.finished");
    log.workflow("flow_2", "写第四章");

    const turns = sessionTurns(log.events, SESSION);
    expect(turns.map(({ turn, runId, kind }) => [turn, runId, kind])).toEqual([
      [1, "run_a", "chat"],
      [2, "run_b", "chat"],
      [3, "flow_1", "workflow"],
    ]);
    expect(turns[0]).toMatchObject({ user: "第一问", assistant: "第一答" });
    expect(turns[2]!.assistant).toBeUndefined();
    const outcome = turns[2]!.outcome!;
    expect(outcome).toContain("工作流已完成");
    expect(outcome.match(/\.tex/gu)).toHaveLength(10);
    expect(outcome).toContain("等 12 个文件");
    expect(outcome).toContain("还有 1 条质询未解决");
  });

  it("失败与停止的工作流写明结果；再次结束时编号不变、结果取最后一次", () => {
    const log = eventLog();
    log.workflow("flow_1", "甲", "failed");
    log.workflow("flow_2", "乙", "cancelled");
    log.chat("run_a", "丙");
    const before = sessionTurns(log.events, SESSION);
    expect(before.map((turn) => turn.outcome)).toEqual([
      "工作流失败，没有写入文件。",
      "工作流已停止，没有写入文件。",
      undefined,
    ]);
    log.add("flow_1", "workflow.finished");
    const after = sessionTurns(log.events, SESSION);
    expect(after.map(({ turn, runId, seq }) => [turn, runId, seq])).toEqual(
      before.map(({ turn, runId, seq }) => [turn, runId, seq]),
    );
    expect(after[0]!.outcome).toContain("已完成");
    // 重启后从库里读回的顺序即使不同，编号也一样。
    expect(sessionTurns([...log.events].reverse(), SESSION)).toEqual(after);
  });

  it("其他会话的轮次不计入", () => {
    const log = eventLog();
    log.chat("run_a", "本会话");
    log.add(
      "other",
      "chat.user_message",
      { text: "别处" },
      { sessionId: "session_2" },
    );
    log.add(
      "other",
      "run.finished",
      { text: "别处" },
      { sessionId: "session_2" },
    );
    expect(sessionTurns(log.events, SESSION)).toHaveLength(1);
  });
});

describe("应整理的轮次", () => {
  const pending = (log: ReturnType<typeof eventLog>) =>
    pendingTurns(log.events, SESSION).map((turn) => turn.runId);

  it("都能原样带入时不整理；放不下后整理除最近两轮以外的全部", () => {
    const log = eventLog();
    for (let index = 1; index <= 6; index += 1) log.chat(`run_${index}`, "问");
    expect(pending(log)).toEqual([]);
    log.chat("run_7", "问");
    expect(pending(log)).toEqual(["run_1", "run_2", "run_3", "run_4", "run_5"]);
  });

  it("工作流结束后即整理，之后的最近两轮问答不动", () => {
    const log = eventLog();
    log.workflow("flow_1", "写第一章", "finished");
    log.chat("run_1", "问");
    log.chat("run_2", "问");
    expect(pending(log)).toEqual(["flow_1"]);
  });

  it("工作流排在最近问答之后时连同前面的问答一起整理，保持连续", () => {
    const log = eventLog();
    log.chat("run_1", "问");
    log.chat("run_2", "问");
    log.workflow("flow_1", "写第一章", "finished");
    expect(pending(log)).toEqual(["run_1", "run_2", "flow_1"]);
    const turns = sessionTurns(log.events, SESSION);
    expect(turnsAfter(turns, turns[2]!.seq)).toEqual([]);
  });
});
