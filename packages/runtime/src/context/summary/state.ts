import type { Event, SummaryEntry } from "@wordhub/contracts";
import { selectSessionHistory } from "../history.js";
import { entryNumber, repeatsDismissed, type SummaryContent } from "./merge.js";
import { type SessionTurn, sessionTurns } from "./turns.js";

export const SUMMARY_UPDATED = "session.summary.updated";
export const SUMMARY_FAILED = "session.summary.failed";
export const SUMMARY_ENTRY = "session.summary.entry";

/** 最近两轮问答总会原样带入，不必整理。 */
const PROTECTED_CHAT_TURNS = 2;

export type SummaryUsage = {
  inputTokens: number;
  outputTokens: number;
  /** 价格未知时省略。 */
  costUsd?: number;
};

export type StoredSummary = {
  content?: SummaryContent;
  updatedAt?: string;
  model?: string;
  /** 历次整理的累计费用，含失败的请求。 */
  costUsd?: number;
  /** 最近一次整理失败的原因，成功后清除。 */
  error?: string;
  /** 下一个可用的条目编号；用过的编号不再分配。 */
  nextNumber: number;
};

export const emptyContent = (): SummaryContent => ({
  coveredTurns: 0,
  throughSeq: 0,
  entries: [],
  progress: "",
});

/** 当前状态 = 最后一次整理的结果，叠加其后作者的作废与恢复。 */
export function readSummary(
  events: readonly Event[],
  sessionId: string,
): StoredSummary {
  const summary: StoredSummary = { nextNumber: 1 };
  for (const event of events) {
    if (event.sessionId !== sessionId) continue;
    const { payload } = event;
    if (event.type === SUMMARY_UPDATED || event.type === SUMMARY_FAILED) {
      const cost = (payload.usage as SummaryUsage | undefined)?.costUsd;
      if (cost !== undefined) summary.costUsd = (summary.costUsd ?? 0) + cost;
    }
    if (event.type === SUMMARY_FAILED) summary.error = String(payload.reason);
    if (event.type === SUMMARY_UPDATED) {
      const entries = payload.entries as SummaryEntry[];
      summary.content = {
        coveredTurns: Number(payload.coveredTurns),
        throughSeq: Number(payload.throughSeq),
        entries: entries.map((entry) => ({ ...entry })),
        progress: String(payload.progress ?? ""),
      };
      summary.updatedAt = event.occurredAt;
      summary.model =
        typeof payload.model === "string" ? payload.model : undefined;
      summary.error = undefined;
      for (const { id } of entries)
        summary.nextNumber = Math.max(summary.nextNumber, entryNumber(id) + 1);
    }
    if (event.type === SUMMARY_ENTRY) {
      const entry = summary.content?.entries.find(
        ({ id }) => id === payload.entryId,
      );
      if (entry) entry.status = payload.active ? "active" : "dismissed";
    }
  }
  return summary;
}

/**
 * 应整理的轮次：未覆盖部分里，到最后一个可以整理的轮次为止的连续前缀。
 * 最近两轮问答留给历史原样带入；但工作流请求不会原样带入，
 * 它排在这两轮之后时连同前面的问答一起整理，重复带入无妨，跳过会丢轮次。
 */
export function turnsAfter(
  turns: readonly SessionTurn[],
  throughSeq: number,
): SessionTurn[] {
  const recent = new Set(
    turns
      .filter((turn) => turn.kind === "chat")
      .slice(-PROTECTED_CHAT_TURNS)
      .map((turn) => turn.runId),
  );
  const rest = turns.filter((turn) => turn.seq > throughSeq);
  while (rest.length && recent.has(rest.at(-1)!.runId)) rest.pop();
  return rest;
}

/** 有轮次既没被摘要覆盖、下一次也不会原样带入时，返回应整理的轮次；否则为空。 */
export function pendingTurns(
  events: readonly Event[],
  sessionId: string,
): SessionTurn[] {
  const throughSeq = readSummary(events, sessionId).content?.throughSeq ?? 0;
  const turns = sessionTurns(events, sessionId);
  const history = selectSessionHistory(events, { sessionId });
  const verbatim = new Set(
    history.excerptedTurns ? [] : history.turns.map((turn) => turn.runId),
  );
  return turns.some(
    (turn) => turn.seq > throughSeq && !verbatim.has(turn.runId),
  )
    ? turnsAfter(turns, throughSeq)
    : [];
}

/**
 * 用重建结果替换现有摘要，保留作者作废的条目。
 * initial 是重建开始时已作废的条目编号；期间被恢复的照常有效，新作废的同样挡住重建出的条目。
 */
export function finishRebuild(
  rebuilt: SummaryContent,
  current: SummaryContent | undefined,
  initial: ReadonlySet<string>,
): SummaryContent {
  const kept = (current?.entries ?? []).filter(
    (entry) => entry.status === "dismissed" || initial.has(entry.id),
  );
  const dismissed = kept.filter((entry) => entry.status === "dismissed");
  const fresh = rebuilt.entries.filter(
    (entry) =>
      !initial.has(entry.id) &&
      !dismissed.some((item) => repeatsDismissed(entry, item)),
  );
  return {
    ...rebuilt,
    entries: [...kept, ...fresh].sort(
      (a, b) => entryNumber(a.id) - entryNumber(b.id),
    ),
  };
}
