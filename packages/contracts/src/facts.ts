import type { Event } from "./domain.js";

/** 史官抽取的事实类别（M4.5）。 */
export const FACT_KINDS = [
  "character_state",
  "term",
  "foreshadow",
  "event",
  "relation",
] as const;
export type FactKind = (typeof FACT_KINDS)[number];

export const FACT_KIND_LABELS: Record<FactKind, string> = {
  character_state: "人物状态",
  term: "新名词",
  foreshadow: "伏笔",
  event: "关键事件",
  relation: "人物关系",
};

export type NovelFactStatus = "proposed" | "confirmed" | "rejected";

/** 带正文锚点的事实：quote 是逐字出现在 chapter 里的原文。 */
export type NovelFact = {
  id: string;
  kind: FactKind;
  subject: string;
  /** 仅 relation：关系的另一端（subject → object） */
  object?: string;
  /** 仅 relation：关系名，如“师徒”“仇敌”“夫妻” */
  relation?: string;
  statement: string;
  /** 相对路径，如 chapters/第五章.md */
  chapter: string;
  quote: string;
  status: NovelFactStatus;
  proposedAt: string;
  decidedAt?: string;
  runId?: string;
  /** 史官对不确定之处的备注 */
  note?: string;
};

export type ChapterSummary = {
  chapter: string;
  text: string;
  at: string;
};

/** 整本书整理的进度，由后台维护；不入库，重启后按已整理的章节重新得出。 */
export type FactCollection = {
  /** 有正文、还没整理过（或整理后又改过）的章节，按章节先后。 */
  pending: string[];
  /** 正在整理：当前章、本次已完成几章、本次共几章。 */
  running?: { chapter: string; done: number; total: number };
  /** 上一次中途失败的章节与原因；重新开始后清除。 */
  failed?: { chapter: string; reason: string };
};

/** 进度变化时推送的 run.event。 */
export type FactCollectionMessage = {
  type: "facts.collection";
  projectId: string;
  collection: FactCollection;
};

const asString = (value: unknown): string | undefined =>
  typeof value === "string" && value.trim() ? value : undefined;

/**
 * 由事件日志投影出事实列表：fact.proposed 建立，fact.confirmed / fact.rejected 决定状态，
 * 以最后一次决定为准（用户可以改主意）。按章节与提出顺序稳定排序。
 */
export function projectFacts(events: readonly Event[]): NovelFact[] {
  const facts = new Map<string, NovelFact>();
  for (const event of [...events].sort((a, b) => a.seq - b.seq)) {
    const payload = (event.payload ?? {}) as Record<string, unknown>;
    if (event.type === "fact.proposed") {
      const id = asString(payload.factId);
      const kind = payload.kind;
      const subject = asString(payload.subject);
      const statement = asString(payload.statement);
      const chapter = asString(payload.chapter);
      const quote = asString(payload.quote);
      if (
        !id ||
        !subject ||
        !statement ||
        !chapter ||
        !quote ||
        !FACT_KINDS.includes(kind as FactKind)
      )
        continue;
      const object = asString(payload.object)?.trim();
      const relation = asString(payload.relation)?.trim();
      // 关系必须有两端和关系名；缺了就不是一条可画的关系
      if (kind === "relation" && (!object || !relation)) continue;
      facts.set(id, {
        id,
        kind: kind as FactKind,
        subject,
        ...(kind === "relation" ? { object, relation } : {}),
        statement,
        chapter,
        quote,
        status: "proposed",
        proposedAt: event.occurredAt,
        runId: event.runId,
        note: asString(payload.note),
      });
    } else if (
      event.type === "fact.confirmed" ||
      event.type === "fact.rejected"
    ) {
      const fact = facts.get(asString(payload.factId) ?? "");
      if (!fact) continue;
      fact.status = event.type === "fact.confirmed" ? "confirmed" : "rejected";
      fact.decidedAt = event.occurredAt;
    }
  }
  return [...facts.values()];
}

/** 最近一次为每章写下的摘要（后写的覆盖先写的）。 */
export function projectSummaries(events: readonly Event[]): ChapterSummary[] {
  const byChapter = new Map<string, ChapterSummary>();
  for (const event of [...events].sort((a, b) => a.seq - b.seq)) {
    if (event.type !== "chapter.summary") continue;
    const payload = (event.payload ?? {}) as Record<string, unknown>;
    const chapter = asString(payload.chapter);
    const text = asString(payload.text);
    if (chapter && text)
      byChapter.set(chapter, { chapter, text, at: event.occurredAt });
  }
  return [...byChapter.values()];
}

/** 用户已确认定稿的章节路径集合：最后一次 chapter.finalized 生效。 */
export function projectFinalized(events: readonly Event[]): Set<string> {
  const result = new Set<string>();
  for (const event of [...events].sort((a, b) => a.seq - b.seq)) {
    if (event.type !== "chapter.finalized") continue;
    const chapter = asString(
      (event.payload as Record<string, unknown> | undefined)?.chapter,
    );
    if (chapter) result.add(chapter);
  }
  return result;
}
