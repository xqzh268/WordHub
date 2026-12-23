import { lstat } from "node:fs/promises";
import path from "node:path";
import type { LatexDiagnosticPayload, LatexIssue } from "@wordhub/contracts";
import { readLatexFile } from "./files.js";

export type LatexCheckResult = {
  status: "clean" | "issues" | "skipped";
  reason?: string;
  issues: LatexIssue[];
};

const OVERFULL_MIN_PT = 10;
const ERRORS_PER_LINE = 3;
const OVERFULL = /^Overfull \\hbox \((\d+(?:\.\d+)?)pt too wide\)/u;
/** 段落或表格的起止行；报告位置是引擎读到的行，通常已在内容之后。 */
const RANGE = /at lines (\d+)--(\d+)/u;
/** 与正文无关：BibTeX 空文献库，以及引擎对前面错误的概括。 */
const NOISE =
  /I found no \\(?:citation|bibdata|bibstyle)|(?:errors|warnings) were issued by|^halted on potentially-recoverable error/iu;
const INCLUDE = /^\s*\\(?:include|input|subfile)\s*\{([^{}]+)\}/u;

const location = (issue: LatexIssue) => `${issue.file}:${issue.line ?? 0}`;

/** 把编译诊断整理成需要处理的问题：全部错误，以及明显超宽的内容。 */
export function toLatexIssues(
  diagnostics: readonly LatexDiagnosticPayload[],
): LatexIssue[] {
  return diagnostics.flatMap(({ severity, message, location }) => {
    const width = Number(OVERFULL.exec(message)?.[1]);
    const overfull = width > OVERFULL_MIN_PT;
    if ((severity !== "error" && !overfull) || NOISE.test(message)) return [];
    // 页眉页脚在输出页面时才排，报告的位置与内容无关
    const placed = !message.includes("while \\output is active");
    const start = overfull ? Number(RANGE.exec(message)?.[1]) : 0;
    const line = start || location?.line;
    return [
      {
        file: (placed && location?.relativePath) || "",
        ...(placed && line ? { line } : {}),
        kind: overfull ? ("overfull" as const) : ("error" as const),
        message: message.replace(/^!\s*/u, "").trim(),
        ...(overfull ? { widthPt: width } : {}),
      },
    ];
  });
}

/** 合并多轮排版重复报告的同一处问题；同一行的多条错误多半由第一条引起，只留前几条。 */
export function mergeLatexIssues(issues: readonly LatexIssue[]): LatexIssue[] {
  const merged = new Map<string, LatexIssue>();
  const errors = new Map<string, number>();
  for (const issue of issues) {
    const place = location(issue);
    if (issue.kind === "overfull") {
      // 没有位置的超宽无法判断是否同一处，按宽度区分
      const key = `overfull:${issue.file ? place : issue.message}`;
      const known = merged.get(key);
      if (!known || (known.widthPt ?? 0) < (issue.widthPt ?? 0))
        merged.set(key, issue);
      continue;
    }
    const key = `error:${place}:${issue.message}`;
    if (merged.has(key)) continue;
    const seen = errors.get(place) ?? 0;
    if (issue.file && issue.line && seen >= ERRORS_PER_LINE) continue;
    errors.set(place, seen + 1);
    merged.set(key, issue);
  }
  return [...merged.values()];
}

/**
 * 章节最后一段没有以空行结束，或缺右花括号一直读到文件末尾时，引擎把问题报在主文件的 \include 行。
 * 这里改回被引入的章节。
 */
export async function attributeToIncluded(
  issues: readonly LatexIssue[],
  projectRoot: string,
): Promise<LatexIssue[]> {
  const sources = new Map<string, string[]>();
  const linesOf = async (file: string) => {
    const known = sources.get(file);
    if (known) return known;
    const lines = await readLatexFile(projectRoot, file).then(
      ({ content }) => content.split(/\r?\n/u),
      () => [],
    );
    sources.set(file, lines);
    return lines;
  };
  const result: LatexIssue[] = [];
  for (const issue of issues) {
    // 超宽的 line 已换成段落起始行，include 行在范围末尾
    const reported = Number(RANGE.exec(issue.message)?.[2]) || issue.line;
    const include =
      issue.file && reported
        ? INCLUDE.exec((await linesOf(issue.file))[reported - 1] ?? "")?.[1]
        : undefined;
    const target = include?.trim().replace(/(?<!\.tex)$/iu, ".tex");
    const lines = target ? await linesOf(target) : [];
    if (!target || !lines.length) {
      result.push(issue);
      continue;
    }
    let last = lines.length;
    while (last > 1 && !lines[last - 1]?.trim()) last--;
    result.push({
      ...issue,
      file: target,
      line:
        issue.kind === "overfull" && issue.line && issue.line <= last
          ? issue.line
          : last,
    });
  }
  return result;
}

/** 临时副本只含 LaTeX 相关文件；项目里存在的数据、代码文件在副本里报“找不到”不算问题。 */
export async function dropCopyOnlyErrors(
  issues: readonly LatexIssue[],
  projectRoot: string,
): Promise<LatexIssue[]> {
  const kept: LatexIssue[] = [];
  for (const issue of issues) {
    const missing = /File [`'"]([^`'"]+)['"] not found/iu.exec(
      issue.message,
    )?.[1];
    const target = missing ? path.resolve(projectRoot, missing) : undefined;
    if (
      target?.startsWith(projectRoot + path.sep) &&
      (await lstat(target).then(
        () => true,
        () => false,
      ))
    )
      continue;
    kept.push(issue);
  }
  return kept;
}
