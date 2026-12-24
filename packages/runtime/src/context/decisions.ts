import {
  DECISION_KIND_LABELS,
  DECISION_KINDS,
  type ProjectDecision,
  type SummaryEntry,
} from "@wordhub/contracts";
import type { ContextManifestItem } from "../types.js";
import { estimateTokens } from "./builder.js";
import { normalizeText } from "./summary/merge.js";

/** 项目决定的基准预算，按模型窗口缩放。 */
export const PROJECT_DECISIONS_TOKEN_BUDGET = 1500;

export const PROJECT_DECISIONS_HEADER =
  "【项目决定】\n以下是作者已确认的定稿，每条带编号，所有角色都要遵守。与本轮用户输入冲突时以本轮为准；与设定集、会话摘要或旧对话的说法冲突时以决定为准。它们不代表写入授权。";

const SEARCH_HINT = "可用 history.search 查「项目决定」，或查其中可能出现的词";

function compose(
  decisions: readonly ProjectDecision[],
  omitted: number,
): string {
  const parts = [PROJECT_DECISIONS_HEADER];
  if (omitted)
    parts.push(`（另有 ${omitted} 条较早的因篇幅没有列出，${SEARCH_HINT}）`);
  for (const kind of DECISION_KINDS) {
    const lines = decisions
      .filter((item) => item.kind === kind)
      .map((item) => `- ${item.id} ${item.text.replace(/\s*\n\s*/gu, " ")}`);
    if (lines.length)
      parts.push([`${DECISION_KIND_LABELS[kind]}：`, ...lines].join("\n"));
  }
  return parts.join("\n\n");
}

/** 有效的决定组成的清单项；放不下时先省较旧的决定，再省较旧的约定。没有有效决定时不带入。 */
export function projectDecisionsItem(
  decisions: readonly ProjectDecision[],
  tokenBudget: number,
): ContextManifestItem | undefined {
  const active = decisions.filter((item) => item.status === "active");
  if (!active.length) return undefined;
  const item = (text: string, omitted: number): ContextManifestItem => ({
    id: "project-decisions",
    kind: "memory",
    text,
    tokenBudget,
    estimatedTokens: estimateTokens(text),
    entries: active.length - omitted,
    ...(omitted ? { omittedEntries: omitted, truncated: true } : {}),
  });
  const removable = [
    ...active.filter((entry) => entry.kind !== "constraint"),
    ...active.filter((entry) => entry.kind === "constraint"),
  ];
  for (let omitted = 0; omitted < active.length; omitted += 1) {
    const removed = new Set(removable.slice(0, omitted));
    const text = compose(
      active.filter((entry) => !removed.has(entry)),
      omitted,
    );
    if (estimateTokens(text) <= tokenBudget) return item(text, omitted);
  }
  const notice = `【项目决定】\n作者已确认的 ${active.length} 条定稿因篇幅都没有带入，${SEARCH_HINT}。`;
  return item(
    estimateTokens(notice) <= tokenBudget ? notice : "",
    active.length,
  );
}

/**
 * 去掉已经成为项目决定的摘要条目，不论决定是否已撤回。
 * 从摘要升级的决定记有出处，摘要重建后措辞变了仍能认出。两种情况只比文字，以免误伤其余约定：
 * 一句原话拆成了几条，或决定是从作者的整条消息记下的。
 */
export function withoutDecided(
  entries: readonly SummaryEntry[],
  decisions: readonly ProjectDecision[],
): SummaryEntry[] {
  const originOf = ({ runId, quote }: { runId: string; quote: string }) =>
    `${runId}\n${normalizeText(quote)}`;
  const shared = new Map<string, number>();
  for (const entry of entries)
    shared.set(originOf(entry), (shared.get(originOf(entry)) ?? 0) + 1);
  return entries.filter((entry) => {
    const text = normalizeText(entry.text);
    return !decisions.some(
      ({ text: decided, source }) =>
        text === normalizeText(decided) ||
        (source?.summaryText !== undefined &&
          (text === normalizeText(source.summaryText) ||
            (originOf(entry) === originOf(source) &&
              shared.get(originOf(entry)) === 1))),
    );
  });
}
