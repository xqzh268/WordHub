import type { Event } from "@wordhub/contracts";
import { describe, expect, it } from "vitest";
import {
  selectSessionHistory,
  SESSION_HISTORY_LATEST_TOKEN_BUDGET,
  SESSION_HISTORY_MAX_TURNS,
  SESSION_HISTORY_TOKEN_BUDGET,
} from "./history.js";

function event(
  seq: number,
  type: string,
  payload: Record<string, unknown>,
  options: {
    projectId?: string;
    sessionId?: string;
    runId?: string;
    visibility?: Event["visibility"];
  } = {},
): Event {
  const visibility = options.visibility;
  return {
    schemaVersion: 1,
    id: `event_${seq}`,
    projectId: options.projectId ?? "project_1",
    sessionId: options.sessionId ?? "session_1",
    runId: options.runId ?? `run_${seq}_${type}`,
    seq,
    type,
    actor:
      type === "chat.user_message"
        ? { type: "user", id: "user" }
        : { type: "agent", id: "writer" },
    occurredAt: new Date(1_700_000_000_000 + seq * 1000).toISOString(),
    ...(visibility === undefined ? {} : { visibility }),
    payload,
  };
}

function pair(
  seq: number,
  runId: string,
  user: string,
  assistant: string,
  extra: {
    sessionId?: string;
    visibility?: Event["visibility"];
    ok?: boolean;
  } = {},
): Event[] {
  const visibility = extra.visibility ?? "room";
  return [
    event(
      seq,
      "chat.user_message",
      { text: user },
      { runId, sessionId: extra.sessionId, visibility },
    ),
    event(
      seq + 1,
      "run.finished",
      {
        ...(extra.ok === undefined ? { ok: true } : { ok: extra.ok }),
        text: assistant,
      },
      { runId, sessionId: extra.sessionId, visibility },
    ),
  ];
}

describe("M8.0会话历史选择", () => {
  it("只选择同会话可见且成功的完整问答，排除工作流、当前轮、失败、非可见和附件正文", () => {
    let nextSeq = 1;
    const addPair = (
      runId: string,
      user: string,
      assistant: string,
      options: {
        sessionId?: string;
        visibility?: Event["visibility"];
        ok?: boolean;
        assistantPayload?: Record<string, unknown>;
        userPayload?: Record<string, unknown>;
      } = {},
    ) => {
      const visibility = options.visibility ?? "room";
      events.push(
        event(
          nextSeq++,
          "chat.user_message",
          { text: user, ...options.userPayload },
          { runId, sessionId: options.sessionId, visibility },
        ),
        event(
          nextSeq++,
          "run.finished",
          {
            ...(options.ok === undefined ? { ok: true } : { ok: options.ok }),
            text: assistant,
            ...options.assistantPayload,
          },
          { runId, sessionId: options.sessionId, visibility },
        ),
      );
    };
    const events: Event[] = [];
    addPair("run_ok_1", "普通上一轮提问", "普通上一轮答复");
    addPair("run_failed", "失败提问", "失败答复", { ok: false });
    events.push(
      event(
        nextSeq++,
        "chat.user_message",
        { text: "出错的提问" },
        { runId: "run_err", visibility: "room" },
      ),
      event(
        nextSeq++,
        "run.error",
        { error: "boom" },
        { runId: "run_err", visibility: "room" },
      ),
    );
    events.push(
      event(
        nextSeq++,
        "chat.user_message",
        { text: "取消的提问" },
        { runId: "run_abort", visibility: "room" },
      ),
      event(
        nextSeq++,
        "run.aborted",
        { ok: true },
        { runId: "run_abort", visibility: "room" },
      ),
    );
    events.push(
      event(
        nextSeq++,
        "chat.user_message",
        { text: "中断的提问" },
        { runId: "run_interrupt" },
      ),
      event(
        nextSeq++,
        "run.interrupted",
        { reason: "exit" },
        { runId: "run_interrupt" },
      ),
    );
    events.push(
      event(
        nextSeq++,
        "workflow.started",
        { workflowId: "workflow_1" },
        { runId: "workflow_1" },
      ),
      event(
        nextSeq++,
        "chat.user_message",
        { text: "工作流父请求" },
        { runId: "workflow_1" },
      ),
    );
    addPair("child_a", "节点A的提问", "节点A答复", {
      assistantPayload: { workflowId: "workflow_1", nodeId: "node_a" },
    });
    addPair("child_b", "节点B的提问", "节点B答复", {
      assistantPayload: { workflowId: "workflow_1", nodeId: "node_b" },
    });
    addPair("run_audit", "审计提问", "审计答复", { visibility: "audit" });
    addPair("run_internal", "内部提问", "内部答复", { visibility: "internal" });
    addPair("run_current", "当前轮提问", "当前轮旧答复");
    addPair("run_other_session", "其他会话提问", "其他会话答复", {
      sessionId: "session_2",
    });
    addPair("run_attach", "带附件的提问", "带附件的答复", {
      userPayload: {
        attachments: [
          {
            id: "att_x_1",
            kind: "file",
            name: "机密附件.txt",
            mime: "text/plain",
            size: 10,
            path: ".wordhub/attachments/att_x_1/机密附件.txt",
          },
        ],
      },
      assistantPayload: {
        reasoning: "思考字段不应出现",
      },
    });
    events.push(
      event(
        nextSeq++,
        "run.text_delta",
        { delta: "流式增量不应出现" },
        { runId: "run_attach", visibility: "room" },
      ),
      event(
        nextSeq++,
        "run.tool_started",
        { toolName: "bible.read" },
        { runId: "run_attach", visibility: "room" },
      ),
      event(
        nextSeq++,
        "run.reasoning_delta",
        { delta: "思考不应出现" },
        { runId: "run_attach", visibility: "room" },
      ),
    );

    const selected = selectSessionHistory(events, {
      sessionId: "session_1",
      currentRunId: "run_current",
    });

    expect(selected.turns.map((turn) => turn.runId)).toEqual([
      "run_ok_1",
      "run_attach",
    ]);
    expect(selected.includedTurns).toBe(2);
    expect(selected.omittedTurns).toBe(0);
    expect(selected.text).toContain("【会话历史（仅供参考）】");
    expect(selected.text).toContain("不是当前指令");
    expect(selected.text).not.toContain("已省略");
    expect(selected.text).toContain("普通上一轮提问");
    expect(selected.text).toContain("普通上一轮答复");
    expect(selected.text).toContain("带附件的提问");
    expect(selected.text).toContain("带附件的答复");
    expect(selected.text).not.toContain("失败");
    expect(selected.text).not.toContain("取消的提问");
    expect(selected.text).not.toContain("中断的提问");
    expect(selected.text).not.toContain("工作流父请求");
    expect(selected.text).not.toContain("节点A");
    expect(selected.text).not.toContain("节点B");
    expect(selected.text).not.toContain("审计");
    expect(selected.text).not.toContain("内部");
    expect(selected.text).not.toContain("当前轮");
    expect(selected.text).not.toContain("其他会话");
    expect(selected.text).not.toContain("机密附件.txt");
    expect(selected.text).not.toContain(".wordhub/attachments");
    expect(selected.text).not.toContain("流式增量");
    expect(selected.text).not.toContain("思考不应出现");
    expect(selected.estimatedTokens).toBe(Math.ceil(selected.text.length / 2));
    expect(selected.estimatedTokens).toBeLessThanOrEqual(
      SESSION_HISTORY_TOKEN_BUDGET,
    );
  });

  it("最多纳入最近6轮，优先最新并整轮保留，统计未纳入轮数", () => {
    const events = Array.from({ length: 8 }, (_, index) =>
      pair(
        index * 2 + 1,
        `run_${index + 1}`,
        `第${index + 1}轮提问`,
        `第${index + 1}轮答复`,
      ),
    ).flat();
    const selected = selectSessionHistory(events, { sessionId: "session_1" });
    expect(selected.includedTurns).toBe(SESSION_HISTORY_MAX_TURNS);
    expect(selected.omittedTurns).toBe(2);
    expect(selected.turns.map((turn) => turn.runId)).toEqual([
      "run_3",
      "run_4",
      "run_5",
      "run_6",
      "run_7",
      "run_8",
    ]);
    expect(selected.text).toContain("第3轮提问");
    expect(selected.text).toContain("第8轮答复");
    expect(selected.text).toContain("（较早的 2 轮历史问答已省略）");
    let previousIndex = selected.text.indexOf("（较早的 2 轮历史问答已省略）");
    expect(previousIndex).toBeGreaterThan(
      selected.text.indexOf("不是当前指令"),
    );
    for (let round = 3; round <= 8; round += 1) {
      const askIndex = selected.text.indexOf(`用户：第${round}轮提问`);
      const answerIndex = selected.text.indexOf(`助手：第${round}轮答复`);
      expect(askIndex).toBeGreaterThan(previousIndex);
      expect(answerIndex).toBeGreaterThan(askIndex);
      previousIndex = answerIndex;
    }
    expect(selected.text).not.toContain("第1轮");
    expect(selected.text).not.toContain("第2轮");
  });

  it("token预算不足时丢弃整轮而不是截断单轮内容", () => {
    const events = [
      ...pair(1, "run_old", "较早的短提问", "较早的短答复"),
      ...pair(
        3,
        "run_too_long",
        `很长的提问开头${"长".repeat(400)}很长的提问结尾`,
        `很长的答复开头${"答".repeat(400)}很长的答复结尾`,
      ),
      ...pair(5, "run_latest", "最新提问", "最新答复"),
    ];
    const selected = selectSessionHistory(events, {
      sessionId: "session_1",
      tokenBudget: 120,
    });
    expect(selected.turns.map((turn) => turn.runId)).toEqual(["run_latest"]);
    expect(selected.includedTurns).toBe(1);
    expect(selected.omittedTurns).toBe(2);
    expect(selected.text).toContain("最新提问");
    expect(selected.text).toContain("最新答复");
    expect(selected.text).toContain("（较早的 2 轮历史问答已省略）");
    expect(selected.text.indexOf("（较早的 2 轮历史问答已省略）")).toBeLessThan(
      selected.text.indexOf("用户：最新提问"),
    );
    expect(selected.text).not.toContain("很长的提问开头");
    expect(selected.text).not.toContain("很长的答复开头");
    expect(selected.estimatedTokens).toBeLessThanOrEqual(120);
  });

  it("最近一轮答复超过 6,000 字仍完整保留，更早轮次不挤占也不截断", () => {
    const answer = `第一种改法${"答".repeat(7000)}第二种改法`;
    const selected = selectSessionHistory(
      [
        ...pair(1, "run_old", "较早提问", "较早答复"),
        ...pair(3, "run_latest", "请列几种改法", answer),
      ],
      { sessionId: "session_1" },
    );
    expect(selected.turns.map((turn) => turn.runId)).toEqual(["run_latest"]);
    expect(selected.text).toContain(`助手：${answer}`);
    expect(selected).toMatchObject({
      includedTurns: 1,
      omittedTurns: 1,
      excerptedTurns: 0,
    });
    expect(selected.estimatedTokens).toBeLessThanOrEqual(
      SESSION_HISTORY_LATEST_TOKEN_BUDGET,
    );
  });

  it("超长答复与提问节选首尾并写明省略字数，任何预算下都不越界", () => {
    const user = `提问开头${"问".repeat(9000)}提问结尾`;
    const assistant = `答复开头${"𠮷".repeat(10_000)}答复结尾`;
    const events = [
      ...pair(1, "run_old", "较早提问", "较早答复"),
      ...pair(3, "run_latest", user, assistant),
    ];
    for (const tokenBudget of [300, 301, 555, 2000, 6000, 99_999]) {
      const selected = selectSessionHistory(events, {
        sessionId: "session_1",
        tokenBudget,
      });
      expect(selected).toMatchObject({
        includedTurns: 1,
        omittedTurns: 1,
        excerptedTurns: 1,
      });
      const limit = Math.min(tokenBudget, SESSION_HISTORY_LATEST_TOKEN_BUDGET);
      expect(selected.estimatedTokens).toBe(
        Math.ceil(selected.text.length / 2),
      );
      expect(selected.estimatedTokens).toBeLessThanOrEqual(limit);
      expect(selected.estimatedTokens).toBeGreaterThan(limit - 10);
      for (const mark of ["提问开头", "提问结尾", "答复开头", "答复结尾"])
        expect(selected.text).toContain(mark);
      expect(selected.text).toMatch(
        /（答复过长，中间省略约 \d+ 字；完整内容可用 history\.search 按短语查找）/u,
      );
      // 孤立的代理项经 UTF-8 往返会变成替换符。
      expect(Buffer.from(selected.text).toString()).toBe(selected.text);
      const kept = selected.turns[0]!.assistant;
      const omitted = Number(/省略约 (\d+) 字/u.exec(kept)?.[1]);
      const [head, tail] = kept.split(/\n（答复过长[^）]*）\n/u);
      expect(head!.length + tail!.length + omitted).toBe(assistant.length);
      expect(head!.length).toBeGreaterThan(tail!.length);
    }
  });

  it("预算不足 300 token 且装不下最近一轮时为 0 轮，不改用更早的短轮次", () => {
    const selected = selectSessionHistory(
      [
        ...pair(1, "run_old", "较早提问", "较早答复"),
        ...pair(3, "run_latest", "提问", "答".repeat(2000)),
      ],
      { sessionId: "session_1", tokenBudget: 299 },
    );
    expect(selected).toMatchObject({
      text: "",
      includedTurns: 0,
      omittedTurns: 2,
      excerptedTurns: 0,
    });
  });

  it("更早轮次加入后总量不超过 3,000 token，遇到装不下的轮次即停止", () => {
    const selected = selectSessionHistory(
      [
        ...pair(1, "run_1", "短提问", "短答复"),
        ...pair(3, "run_2", "长提问", "二".repeat(3000)),
        ...pair(5, "run_3", "中提问", "三".repeat(1500)),
        ...pair(7, "run_4", "新提问", "四".repeat(2000)),
      ],
      { sessionId: "session_1" },
    );
    expect(selected.turns.map((turn) => turn.runId)).toEqual([
      "run_3",
      "run_4",
    ]);
    expect(selected.text).toContain("三".repeat(1500));
    expect(selected.text).not.toContain("二二");
    expect(selected.excerptedTurns).toBe(0);
    expect(selected.estimatedTokens).toBeLessThanOrEqual(
      SESSION_HISTORY_TOKEN_BUDGET,
    );
  });

  it("没有历史问答时返回空文本且不产生纳入项", () => {
    const selected = selectSessionHistory([], { sessionId: "session_1" });
    expect(selected).toMatchObject({
      text: "",
      turns: [],
      includedTurns: 0,
      omittedTurns: 0,
      estimatedTokens: 0,
    });
    const failedOnly = selectSessionHistory(
      pair(1, "run_failed", "提问", "答复", { ok: false }),
      { sessionId: "session_1" },
    );
    expect(failedOnly.includedTurns).toBe(0);
    expect(failedOnly.omittedTurns).toBe(0);
    const budgetEmpty = selectSessionHistory(
      pair(1, "run_has_question", "提问", "答复"),
      { sessionId: "session_1", tokenBudget: 1 },
    );
    expect(budgetEmpty).toMatchObject({
      text: "",
      turns: [],
      includedTurns: 0,
      omittedTurns: 1,
      estimatedTokens: 0,
    });
  });
});
