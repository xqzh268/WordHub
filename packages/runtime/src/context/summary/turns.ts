import type { Event } from "@wordhub/contracts";
import { completedChatTurns } from "../history.js";

export type SessionTurn = {
  /** 会话内从 1 开始的轮号；轮次按结束先后排列，重启后不变。 */
  turn: number;
  runId: string;
  kind: "chat" | "workflow";
  /** 作者输入的原始文本，不含附件正文。 */
  user: string;
  assistant?: string;
  /** 工作流请求的结果说明，由程序写成。 */
  outcome?: string;
  seq: number;
};

const MAX_WRITTEN_PATHS = 10;

const TERMINAL_LABELS: Record<string, string> = {
  "workflow.finished": "已完成",
  "workflow.failed": "失败",
  "workflow.cancelled": "已停止",
};
const DETAIL_EVENTS = new Set([
  "file.updated",
  "challenge.raise",
  "challenge.resolved",
  "escalation.resolved",
]);

function describeOutcome(label: string, details: readonly Event[]): string {
  const paths = new Set<string>();
  const open = new Set<string>();
  const resolved = new Set<string>();
  for (const { type, payload } of details) {
    if (type === "file.updated") {
      if (typeof payload.path === "string")
        paths.add(payload.path.replaceAll("\\", "/"));
    } else if (typeof payload.threadId === "string")
      (type === "challenge.raise" ? open : resolved).add(payload.threadId);
  }
  const unresolved = [...open].filter((id) => !resolved.has(id)).length;
  const listed = [...paths].slice(0, MAX_WRITTEN_PATHS).join("、");
  const written =
    paths.size > MAX_WRITTEN_PATHS
      ? `${listed} 等 ${paths.size} 个文件`
      : listed;
  const outcome = paths.size
    ? `工作流${label}，写入 ${written}`
    : `工作流${label}，没有写入文件`;
  return unresolved
    ? `${outcome}，还有 ${unresolved} 条质询未解决。`
    : `${outcome}。`;
}

/** 工作流请求：每个父运行一轮。内部子任务、没有结束的工作流不算。 */
function workflowTurns(
  events: readonly Event[],
  sessionId: string,
): Omit<SessionTurn, "turn">[] {
  const requests = new Map<
    string,
    { user?: string; label?: string; seq?: number; details: Event[] }
  >();
  const own = events
    .filter((event) => event.sessionId === sessionId)
    .sort((a, b) => a.seq - b.seq);
  for (const event of own)
    if (event.type === "workflow.started")
      requests.set(event.runId, { details: [] });
  if (!requests.size) return [];
  for (const event of own) {
    const { type, payload } = event;
    const parent = requests.get(event.runId);
    if (type === "chat.user_message" && parent) {
      if (typeof payload.text === "string" && payload.text.trim())
        parent.user = payload.text;
    } else if (type in TERMINAL_LABELS && parent) {
      // 裁决后继续会再次结束：结果取最后一次，位置取第一次，轮号才不会变。
      parent.label = TERMINAL_LABELS[type];
      parent.seq ??= event.seq;
    } else if (DETAIL_EVENTS.has(type)) {
      const owner =
        parent ??
        (typeof payload.workflowId === "string"
          ? requests.get(payload.workflowId)
          : undefined);
      owner?.details.push(event);
    }
  }
  return [...requests].flatMap(([runId, { user, label, seq, details }]) =>
    user && label && seq !== undefined
      ? [
          {
            runId,
            kind: "workflow" as const,
            user,
            outcome: describeOutcome(label, details),
            seq,
          },
        ]
      : [],
  );
}

/** 按时间列出会话里已结束的轮次：普通问答与工作流请求。 */
export function sessionTurns(
  events: readonly Event[],
  sessionId: string,
): SessionTurn[] {
  return [
    ...completedChatTurns(events, { sessionId }).map((turn) => ({
      ...turn,
      kind: "chat" as const,
    })),
    ...workflowTurns(events, sessionId),
  ]
    .sort((a, b) => a.seq - b.seq)
    .map((turn, index) => ({ ...turn, turn: index + 1 }));
}
