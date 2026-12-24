import type { SummaryEntry } from "@wordhub/contracts";
import { estimateTokens } from "../builder.js";
import { entryNumber, type SummaryContent } from "./merge.js";

/** 摘要层的基准预算，按模型窗口缩放。 */
export const SESSION_SUMMARY_TOKEN_BUDGET = 2000;

export const SESSION_SUMMARY_HEADER =
  "【会话摘要】\n以下是作者在本会话较早的对话里定下、至今没有撤销的约定与决定，本轮继续遵守；与本轮用户输入冲突时以本轮为准。它们不代表写入授权。";

const SECTIONS = [
  ["constraint", "约定："],
  ["decision", "已决定："],
  ["open", "待办（还没了结）："],
] as const;

export type ComposedSummary = {
  text: string;
  estimatedTokens: number;
  entries: number;
  omittedEntries: number;
  /** 省去了条目、原话或进展。 */
  truncated: boolean;
};

function compose(
  entries: readonly SummaryEntry[],
  options: { quotes: boolean; progress: string; omitted: number },
): string {
  const parts = [SESSION_SUMMARY_HEADER];
  if (options.omitted)
    parts.push(`（另有 ${options.omitted} 条较早的条目因篇幅省略）`);
  for (const [kind, title] of SECTIONS) {
    const lines = entries
      .filter((entry) => entry.kind === kind)
      .map(
        (entry) =>
          `- ${entry.text}${options.quotes ? `（作者原话：“${entry.quote}”）` : ""}`,
      );
    if (lines.length) parts.push([title, ...lines].join("\n"));
  }
  if (options.progress) parts.push(`进展（仅供参考）：${options.progress}`);
  return parts.join("\n\n");
}

/** 放不下时依次省去：原话、进展、较旧的决定与待办、较旧的约定。 */
export function composeSummary(
  content: SummaryContent,
  tokenBudget: number,
): ComposedSummary {
  const active = content.entries
    .filter((entry) => entry.status === "active")
    .sort((a, b) => a.turn - b.turn || entryNumber(a.id) - entryNumber(b.id));
  const { progress } = content;
  const result = (
    entries: readonly SummaryEntry[],
    text: string,
    truncated: boolean,
  ): ComposedSummary => ({
    text,
    estimatedTokens: estimateTokens(text),
    entries: entries.length,
    omittedEntries: active.length - entries.length,
    truncated,
  });
  if (!active.length && !progress) return result([], "", false);

  for (const [quotes, kept] of [
    [true, progress],
    [false, progress],
    [false, ""],
  ] as const) {
    if (!active.length && !kept) break;
    const text = compose(active, { quotes, progress: kept, omitted: 0 });
    if (estimateTokens(text) <= tokenBudget)
      return result(active, text, !quotes || kept !== progress);
  }
  const removable = [
    ...active.filter((entry) => entry.kind !== "constraint"),
    ...active.filter((entry) => entry.kind === "constraint"),
  ];
  for (let omitted = 1; omitted < removable.length; omitted += 1) {
    const removed = new Set(removable.slice(0, omitted));
    const entries = active.filter((entry) => !removed.has(entry));
    const text = compose(entries, { quotes: false, progress: "", omitted });
    if (estimateTokens(text) <= tokenBudget) return result(entries, text, true);
  }
  return result([], "", true);
}
