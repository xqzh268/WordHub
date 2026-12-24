import { describe, expect, it } from "vitest";
import { projectDecisions } from "./decisions.js";
import type { Event } from "./domain.js";

const event = (
  seq: number,
  type: string,
  payload: Record<string, unknown>,
): Event => ({
  id: `e${seq}`,
  seq,
  schemaVersion: 1,
  projectId: "p",
  sessionId: "s",
  runId: "r",
  type,
  actor: { type: "user", id: "user" },
  occurredAt: `2026-12-24T00:00:0${seq}.000Z`,
  visibility: "internal",
  payload,
});

describe("projectDecisions", () => {
  it("新增、修改、撤回依次生效，出处保留", () => {
    const source = { sessionId: "s", runId: "r1", quote: "每章五千字" };
    const events = [
      event(1, "decision.added", {
        id: "D1",
        kind: "constraint",
        text: "每章三千字",
        source,
      }),
      event(2, "decision.updated", { id: "D1", text: "每章五千字" }),
      event(3, "decision.updated", { id: "D1", status: "retired" }),
    ];
    const expected = {
      id: "D1",
      kind: "constraint",
      text: "每章五千字",
      status: "retired",
      source,
      createdAt: "2026-12-24T00:00:01.000Z",
      updatedAt: "2026-12-24T00:00:03.000Z",
    };
    expect(projectDecisions(events)).toEqual([expected]);
    expect(projectDecisions([...events].reverse())).toEqual([expected]);
  });

  it("忽略无法识别的事件与字段", () => {
    expect(
      projectDecisions([
        event(1, "decision.updated", { id: "D9", text: "没有新增过" }),
        event(2, "decision.added", { id: "D1", kind: "x", text: "类别不对" }),
        event(3, "decision.added", { id: "D2", kind: "decision", text: " " }),
        event(4, "decision.added", {
          id: "D3",
          kind: "decision",
          text: "卷名沉沙",
          source: { sessionId: 1 },
        }),
        event(5, "decision.updated", { id: "D3", kind: "x", status: "x" }),
        event(6, "chat.user_message", { text: "无关" }),
      ]).map(({ id, text, status, source }) => [id, text, status, source]),
    ).toEqual([["D3", "卷名沉沙", "active", undefined]]);
  });
});
