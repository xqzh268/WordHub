import type { Event, SummaryEntry } from "@wordhub/contracts";

export const PROJECT = "project_1";
export const SESSION = "session_1";

/** 按顺序拼出一段事件日志，seq 自动递增。 */
export function eventLog() {
  const events: Event[] = [];
  const add = (
    runId: string,
    type: string,
    payload: Record<string, unknown> = {},
    extra: Partial<Event> = {},
  ) => {
    const seq = events.length + 1;
    events.push({
      schemaVersion: 1,
      id: `evt_${seq}`,
      projectId: PROJECT,
      sessionId: SESSION,
      runId,
      seq,
      type,
      actor: { type: "system", id: "test" },
      occurredAt: new Date(1_700_000_000_000 + seq * 1000).toISOString(),
      visibility: "room",
      payload,
      ...extra,
    });
  };
  return {
    events,
    add,
    chat(runId: string, user: string, assistant = "好的。") {
      add(runId, "chat.user_message", { text: user });
      add(runId, "run.finished", { ok: true, text: assistant });
    },
    workflow(runId: string, user: string, end?: string) {
      add(runId, "chat.user_message", { text: user });
      add(runId, "workflow.started", { workflow: "write-chapter" });
      if (end) add(runId, `workflow.${end}`);
    },
  };
}

export const entry = (
  id: string,
  text: string,
  extra: Partial<SummaryEntry> = {},
): SummaryEntry => ({
  id,
  kind: "constraint",
  text,
  quote: text,
  runId: "run_1",
  turn: 1,
  status: "active",
  ...extra,
});
