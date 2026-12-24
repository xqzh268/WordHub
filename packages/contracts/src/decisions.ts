import type { Event } from "./domain.js";

/** 约定：对写法、范围、格式的要求；决定：对内容的选择。 */
export const DECISION_KINDS = ["constraint", "decision"] as const;
export type DecisionKind = (typeof DECISION_KINDS)[number];
export const DECISION_KIND_LABELS: Record<DecisionKind, string> = {
  constraint: "约定",
  decision: "决定",
};

export const DECISION_TEXT_MAX_CHARS = 300;

/** 出处：来自某次会话的哪一轮；从会话摘要升级时另记条目的原文，摘要重建后据此识别同一条。 */
export type DecisionSource = {
  sessionId: string;
  runId: string;
  /** 作者当时的原话，过长时截断。 */
  quote: string;
  summaryText?: string;
};

/** 作者确认过的项目级决定，所有会话与角色都遵守。 */
export type ProjectDecision = {
  /** 项目内稳定的编号，如 D3，不复用。 */
  id: string;
  kind: DecisionKind;
  text: string;
  /** retired 由作者撤回，不再带入，仍可恢复。 */
  status: "active" | "retired";
  source?: DecisionSource;
  createdAt: string;
  updatedAt: string;
};

/** 决定有变化时推送的 run.event；界面收到后重新读取 decision.list。 */
export type ProjectDecisionsMessage = {
  type: "decisions.changed";
  projectId: string;
};

export const DECISION_ADDED = "decision.added";
export const DECISION_UPDATED = "decision.updated";

const isKind = (value: unknown): value is DecisionKind =>
  DECISION_KINDS.includes(value as DecisionKind);

function readSource(value: unknown): DecisionSource | undefined {
  if (!value || typeof value !== "object") return undefined;
  const { sessionId, runId, quote, summaryText } = value as Record<
    string,
    unknown
  >;
  if (
    typeof sessionId !== "string" ||
    typeof runId !== "string" ||
    typeof quote !== "string"
  )
    return undefined;
  return {
    sessionId,
    runId,
    quote,
    ...(typeof summaryText === "string" ? { summaryText } : {}),
  };
}

/** 由事件投影出全部决定，按编号先后排列；无法识别的事件忽略。 */
export function projectDecisions(events: readonly Event[]): ProjectDecision[] {
  const decisions = new Map<string, ProjectDecision>();
  for (const event of [...events].sort((a, b) => a.seq - b.seq)) {
    const { id, kind, text, status, source } = event.payload;
    if (typeof id !== "string") continue;
    if (event.type === DECISION_ADDED) {
      if (typeof text !== "string" || !text.trim() || !isKind(kind)) continue;
      const origin = readSource(source);
      decisions.set(id, {
        id,
        kind,
        text,
        status: "active",
        ...(origin ? { source: origin } : {}),
        createdAt: event.occurredAt,
        updatedAt: event.occurredAt,
      });
    } else if (event.type === DECISION_UPDATED) {
      const current = decisions.get(id);
      if (!current) continue;
      decisions.set(id, {
        ...current,
        ...(typeof text === "string" && text.trim() ? { text } : {}),
        ...(isKind(kind) ? { kind } : {}),
        ...(status === "active" || status === "retired" ? { status } : {}),
        updatedAt: event.occurredAt,
      });
    }
  }
  return [...decisions.values()];
}
