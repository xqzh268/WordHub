import { chapterNumberFromName } from "@wordhub/novel";

/** 编译检查发现的一处问题。 */
export type LatexIssue = {
  /** 项目内相对路径；引擎没有给出可用位置时为空字符串。 */
  file: string;
  line?: number;
  kind: "error" | "overfull";
  message: string;
  widthPt?: number;
};

/** 一次检查覆盖多个章节时，事件里的 chapter 用目录名代替。 */
export const ALL_LATEX_CHAPTERS = "chapters/";

export type LatexCheckedPayload = {
  chapter: string;
  status: "clean" | "issues" | "skipped";
  /** 检查前已完成的修正轮数。 */
  round: number;
  /** 跳过的原因，或修正任务没有完成的原因。 */
  reason?: string;
  issues: LatexIssue[];
  otherIssues: LatexIssue[];
};

export type LedgerCheckedPayload = {
  chapter: string;
  status: "synced" | "clean" | "partial" | "failed";
  /** 检查结束时台账仍然没有的编号。 */
  missing: string[];
  /** 本次交给纲领处理的“待登记”。 */
  unregistered: { line: number; excerpt: string }[];
  /** 本次交给纲领核对的已了结质询。 */
  resolved: { threadId: string; conclusion: string }[];
  /** 本次登记进台账的编号。 */
  registered: string[];
  /** 台账新增的编号数，含为“待登记”论断新编的。 */
  added: number;
  reason?: string;
};

export type QualityNotice = { text: string; tone?: "warn"; detail?: string };
/** 事件与实时消息的字段都未经校验。 */
type Unchecked<T> = { [K in keyof T]?: unknown };

const text = (value: unknown): string =>
  typeof value === "string" ? value : "";
const records = (value: unknown): Record<string, unknown>[] =>
  Array.isArray(value)
    ? value.filter((item) => item && typeof item === "object")
    : [];
const strings = (value: unknown): string[] =>
  Array.isArray(value) ? value.filter((item) => typeof item === "string") : [];
const count = (value: unknown): number => Math.max(0, Number(value) || 0);

function chapterLabel(chapter: string): string {
  if (!chapter || chapter === ALL_LATEX_CHAPTERS) return "各章";
  const number = chapterNumberFromName(chapter);
  return number === undefined
    ? `${chapter.replace(/^chapters\//u, "")} `
    : `第 ${number} 章`;
}

function issueLine(issue: Record<string, unknown>): string {
  const file = text(issue.file);
  const line = count(issue.line);
  const what =
    issue.kind === "overfull"
      ? `内容超出版心 ${count(issue.widthPt).toFixed(0)}pt`
      : text(issue.message);
  if (!file) return line ? `位置不明:${line} ${what}` : `位置不明 ${what}`;
  return `${file}${line ? `:${line}` : ""} ${what}`;
}

const notice = (
  message: string,
  warn: boolean,
  detail: string[],
): QualityNotice => ({
  text: message,
  ...(warn ? { tone: "warn" as const } : {}),
  ...(detail.length ? { detail: detail.join("\n") } : {}),
});

/** latex.checked 事件在聊天里的说明，实时界面与事件回放共用。 */
export function latexCheckedNotice(
  payload: Unchecked<LatexCheckedPayload>,
): QualityNotice {
  const chapter = chapterLabel(text(payload.chapter));
  const round = count(payload.round);
  const reason = text(payload.reason);
  if (payload.status === "skipped")
    return notice(
      round
        ? `${chapter}修正后没有重新检查编译：${reason || "原因不明"}`
        : `没有检查编译：${reason || "原因不明"}`,
      true,
      [],
    );
  const issues = records(payload.issues);
  const others = records(payload.otherIssues);
  const detail = [
    ...(reason ? [reason] : []),
    ...issues.map(issueLine),
    ...(others.length ? ["其他文件：", ...others.map(issueLine)] : []),
  ];
  const withOthers = (message: string): string =>
    others.length
      ? `${message}；其他文件有 ${others.length} 处问题`
      : message;
  const broken = others.some((issue) => issue.kind === "error");
  if (!issues.length)
    return broken
      ? notice(
          `${chapter}没有发现问题，但其他文件有 ${others.length} 处问题，需要你处理`,
          true,
          detail,
        )
      : notice(
          withOthers(
            round
              ? `${chapter}已修正，可以编译，没有超宽内容`
              : `${chapter}可以编译，没有超宽内容`,
          ),
          false,
          detail,
        );
  if (reason)
    return notice(
      withOthers(`${chapter}排版修正没有完成，仍有 ${issues.length} 处问题`),
      true,
      detail,
    );
  if (round >= 2)
    return notice(
      withOthers(`${chapter}修正两轮后仍有 ${issues.length} 处问题`),
      true,
      detail,
    );
  return notice(
    withOthers(`${chapter}还有 ${issues.length} 处排版问题，已交给编辑修正`),
    broken,
    detail,
  );
}

/** ledger.checked 事件在聊天里的说明，实时界面与事件回放共用。 */
export function ledgerCheckedNotice(
  payload: Unchecked<LedgerCheckedPayload>,
): QualityNotice {
  const chapter = text(payload.chapter);
  const reason = text(payload.reason);
  const missing = strings(payload.missing);
  const registered = strings(payload.registered);
  const added = count(payload.added);
  const detail = [
    ...(chapter ? [`章节：${chapter}`] : []),
    ...(reason ? [reason] : []),
    ...(missing.length ? [`仍缺：${missing.join("、")}`] : []),
    ...(registered.length ? [`已登记：${registered.join("、")}`] : []),
    ...records(payload.unregistered).map(
      (item) => `待登记（第 ${count(item.line)} 行）：${text(item.excerpt)}`,
    ),
    ...records(payload.resolved).map(
      (item) => `已了结的质询：${text(item.conclusion)}`,
    ),
  ];
  switch (payload.status) {
    case "clean":
      return notice("台账没有缺漏", false, detail);
    case "synced":
      return notice(
        added
          ? `台账已同步：新增 ${added} 条`
          : "台账已按本章核对，没有新增条目",
        false,
        detail,
      );
    case "partial":
      return notice(
        missing.length
          ? `台账仍缺 ${missing.length} 个编号`
          : "台账只同步了一部分",
        true,
        detail,
      );
    default:
      return notice(
        missing.length
          ? `台账没有同步，仍缺 ${missing.length} 个编号`
          : "台账没有同步",
        true,
        detail,
      );
  }
}
