import {
  DECISION_KINDS,
  DECISION_TEXT_MAX_CHARS,
  type DecisionKind,
  type ProjectDecision,
  type SummaryEntry,
} from "@wordhub/contracts";
import { routeMessage } from "../../lib/agents";
import { m, t } from "../../../i18n";

const GROUP_TITLES: Record<DecisionKind, string> = {
  constraint: m("约定‹分组›"),
  decision: m("决定‹分组›"),
};

/** 有效的按“约定 / 决定”分组，空组不列出；已撤回的归入 retired。 */
export function groupDecisions(decisions: readonly ProjectDecision[]) {
  const active = decisions.filter((item) => item.status === "active");
  return {
    groups: DECISION_KINDS.map((kind) => ({
      kind,
      title: t(GROUP_TITLES[kind]),
      decisions: active.filter((item) => item.kind === kind),
    })).filter((group) => group.decisions.length > 0),
    retired: decisions.filter((item) => item.status !== "active"),
  };
}

/** 一条都没有时返回 undefined，不显示开关；只剩已撤回的仍要显示，才能恢复。 */
export function decisionsHeadline(
  decisions: readonly ProjectDecision[] | undefined,
): string | undefined {
  if (!decisions?.length) return undefined;
  const active = decisions.filter((item) => item.status === "active");
  return t("项目决定 · {n} 条", { n: active.length });
}

/** 摘要条目对应的项目决定：由它升级而来，或文字相同。同时有多条时取仍有效的。 */
export function decisionForEntry(
  entry: SummaryEntry,
  decisions: readonly ProjectDecision[],
): ProjectDecision | undefined {
  const matches = decisions.filter(
    (item) =>
      item.source?.summaryText === entry.text || item.text === entry.text,
  );
  return matches.find((item) => item.status === "active") ?? matches[0];
}

/** 摘要条目旁的升级状态；待办与失效条目不能升级，返回 undefined。 */
export function promotionOf(
  entry: SummaryEntry,
  decisions: readonly ProjectDecision[],
): { note?: string } | undefined {
  if (entry.status !== "active" || entry.kind === "open") return undefined;
  const decision = decisionForEntry(entry, decisions);
  if (!decision) return {};
  return {
    note:
      decision.status === "active"
        ? t("已是项目决定 {id}", { id: decision.id })
        : t("项目决定 {id} 已撤回", { id: decision.id }),
  };
}

/** 由作者消息得到编辑框的默认文字：去掉开头的 @角色，过长时截到上限。 */
export function decisionDraft(message: string): {
  text: string;
  truncated: boolean;
} {
  const text = routeMessage(message.trim()).body.trim();
  if (text.length <= DECISION_TEXT_MAX_CHARS) return { text, truncated: false };
  return {
    // 不把一个补充平面的字切成两半
    text: text
      .slice(0, DECISION_TEXT_MAX_CHARS)
      .replace(/[\uD800-\uDBFF]$/, ""),
    truncated: true,
  };
}

/** 剩余字数；负数表示超出。首尾空白不计。 */
export const remainingChars = (text: string): number =>
  DECISION_TEXT_MAX_CHARS - text.trim().length;
