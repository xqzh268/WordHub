/** 审批卡逐处显示的改动；过长的部分已截去，omitted 是未显示的字符数。 */
export type ApprovalEdit = {
  old: string;
  new: string;
  oldOmitted?: number;
  newOmitted?: number;
};

export const APPROVAL_EDIT_MAX_CHARS = 2000;
export const APPROVAL_EDIT_MAX_COUNT = 50;

const clip = (text: string): string =>
  text.length > APPROVAL_EDIT_MAX_CHARS
    ? text
        .slice(0, APPROVAL_EDIT_MAX_CHARS)
        // 不留下半个代理对
        .replace(/[\uD800-\uDBFF]$/u, "")
    : text;

const omittedCount = (value: unknown): number =>
  typeof value === "number" && Number.isFinite(value) && value > 0
    ? Math.floor(value)
    : 0;

/**
 * 整理审批事件里的改动。写事件、实时界面、事件回放与恢复共用，重复调用结果不变。
 * 没有可用的改动时返回 undefined，旧事件因此照原样显示。
 */
export function sanitizeApprovalEdits(
  raw: unknown,
): ApprovalEdit[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const edits = raw
    .slice(0, APPROVAL_EDIT_MAX_COUNT)
    .flatMap((item): ApprovalEdit[] => {
      if (!item || typeof item !== "object") return [];
      const value = item as Record<string, unknown>;
      if (typeof value.old !== "string" || typeof value.new !== "string")
        return [];
      const before = clip(value.old);
      const after = clip(value.new);
      const oldOmitted =
        value.old.length - before.length + omittedCount(value.oldOmitted);
      const newOmitted =
        value.new.length - after.length + omittedCount(value.newOmitted);
      return [
        {
          old: before,
          new: after,
          ...(oldOmitted ? { oldOmitted } : {}),
          ...(newOmitted ? { newOmitted } : {}),
        },
      ];
    });
  return edits.length ? edits : undefined;
}
