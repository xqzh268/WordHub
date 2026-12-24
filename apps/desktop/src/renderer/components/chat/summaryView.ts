import type {
  SessionSummaryPayload,
  SessionSummaryState,
  SummaryEntry,
  SummaryEntryKind,
} from "@wordhub/contracts";

const KINDS: { kind: SummaryEntryKind; title: string }[] = [
  { kind: "constraint", title: "约定" },
  { kind: "decision", title: "决定" },
  { kind: "open", title: "待办" },
];

/** 有效条目按“约定 / 决定 / 待办”分组，空组不列出；其余状态归入 inactive。 */
export function groupEntries(entries: readonly SummaryEntry[]) {
  const active = entries.filter((entry) => entry.status === "active");
  return {
    groups: KINDS.map(({ kind, title }) => ({
      kind,
      title,
      entries: active.filter((entry) => entry.kind === kind),
    })).filter((group) => group.entries.length > 0),
    inactive: entries.filter((entry) => entry.status !== "active"),
  };
}

export type SummaryHeadline = {
  text: string;
  updating: boolean;
  failed: boolean;
};

/** 没有摘要、没在整理、也没有失败时返回 undefined，摘要条不显示。 */
export function summaryHeadline(
  state: SessionSummaryState | undefined,
): SummaryHeadline | undefined {
  if (!state) return undefined;
  const { summary, updating } = state;
  const failed = !!state.error;
  if (!summary && !updating && !failed) return undefined;
  const active = summary?.entries.filter((entry) => entry.status === "active");
  return {
    text: summary
      ? `会话摘要 · 已整理 ${summary.coveredTurns} 轮 · ${active?.length ?? 0} 条`
      : "会话摘要",
    updating,
    failed,
  };
}

/** 不再带入的条目为何失效；仍有效的返回 undefined。 */
export function inactiveNote(
  entry: SummaryEntry,
  entries: readonly SummaryEntry[],
): string | undefined {
  switch (entry.status) {
    case "replaced": {
      if (!entry.replacedBy) return "已替换";
      const next = entries.find((item) => item.id === entry.replacedBy);
      return `已替换为：${next?.text ?? entry.replacedBy}`;
    }
    case "closed":
      return "已了结";
    case "dismissed":
      return "已作废，不再带给后面的角色";
    default:
      return undefined;
  }
}

/** 面板底部的模型、累计费用与更新时间，缺哪项就不写哪项。 */
export function summaryMeta(summary: SessionSummaryPayload): string[] {
  const updated = new Date(summary.updatedAt);
  return [
    summary.model && `模型 ${summary.model}`,
    summary.costUsd !== undefined && `累计费用 $${summary.costUsd.toFixed(6)}`,
    !Number.isNaN(updated.getTime()) &&
      `更新于 ${updated.toLocaleString("zh-CN", {
        year: "numeric",
        month: "numeric",
        day: "numeric",
        hour: "2-digit",
        minute: "2-digit",
      })}`,
  ].filter((part): part is string => !!part);
}
