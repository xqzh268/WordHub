import {
  ACADEMIC_REVIEW_CHECKLIST,
  DEFAULT_MANUSCRIPT_DIR,
  type AcademicReviewCategory,
  isDocumentPath,
} from "@wordhub/academic";
import type { ProjectKind } from "@wordhub/contracts";
import {
  CHAPTER_PATH_PREFIX,
  isChapterPath,
  NOVEL_REVIEW_CHECKLIST,
  type NovelReviewCategory,
} from "@wordhub/novel";
import { readFile } from "node:fs/promises";
import { safeProjectTarget } from "@wordhub/store";
import type { AcademicMount } from "../academic/config.js";
import { readWorkspaceTextForCitation } from "../academic/workspace.js";

/** 评审质询的一致性分类（兼容小说与学术评审清单）。 */
export type ChallengeCategory = NovelReviewCategory | AcademicReviewCategory;

export type Citation = { source: string; quote: string };

export type VerifyCitationOptions = {
  kind?: ProjectKind;
  documentDir?: string;
  mounts?: readonly AcademicMount[];
};

const MIN_QUOTE_LENGTH = 4;
const MOUNT_CITATION_RE = /^mount:[a-zA-Z0-9_-]+\/.+/u;

/** 去掉空白与引号差异：模型复制原文时常常改动换行、全半角引号。 */
const normalize = (text: string): string =>
  text.replace(/[\s　]+/gu, "").replace(/[“”「」『』"'‘’]/gu, "");

/** 模型常用省略号连接两段原文；逐段核验。 */
const segments = (quote: string): string[] =>
  quote
    .split(/…+|\.{3,}|⋯+/u)
    .map(normalize)
    .filter((part) => part.length > 0);

/** 引文里没有逐字出现在原文中的一段；都在时返回 undefined。 */
export const missingQuotePart = (
  text: string,
  quote: string,
): string | undefined => {
  const source = normalize(text);
  return segments(quote).find((part) => !source.includes(part));
};

const HALF_WIDTH = new Map(
  [..."，。？！：；（）"].map((c, i) => [c, ",.?!:;()"[i]!]),
);
/** 模型抄引文时常把半角标点改成全角，按同一个字符比较。 */
const fold = (text: string): string =>
  normalize(text).replace(/[，。？！：；（）]/gu, (c) => HALF_WIDTH.get(c)!);

/** 忽略空白、引号与标点全半角的差异找到引文，返回正文里的写法；找不到时返回 undefined。 */
export function originalQuote(text: string, quote: string): string | undefined {
  if (text.includes(quote)) return quote;
  const target = fold(quote);
  if (!target) return undefined;
  const positions: number[] = [];
  let bare = "";
  for (let index = 0; index < text.length; index += 1) {
    const char = fold(text[index]!);
    if (!char) continue;
    bare += char;
    positions.push(index);
  }
  const at = bare.indexOf(target);
  return at < 0
    ? undefined
    : text.slice(positions[at], positions[at + target.length - 1]! + 1);
}

function isAllowedCitationSource(
  source: string,
  options?: VerifyCitationOptions,
): boolean {
  if (options?.kind === "academic") {
    const dir = options.documentDir ?? DEFAULT_MANUSCRIPT_DIR;
    if (isDocumentPath(source, dir) || source.startsWith(".wordhub/bible/"))
      return true;
    if (MOUNT_CITATION_RE.test(source)) {
      return !source.includes("..") && !source.includes("\0");
    }
    // 学术项目允许引用项目内可读源码或资料文件，但不允许引用 .wordhub 或 .git 内部文件。
    return (
      source.length > 0 &&
      !source.startsWith("/") &&
      !source.includes("..") &&
      source !== ".wordhub" &&
      !source.startsWith(".wordhub/") &&
      source !== ".git" &&
      !source.startsWith(".git/")
    );
  }
  return isChapterPath(source) || source.startsWith(".wordhub/bible/");
}

/**
 * 逐条核验引文：出处必须是项目内允许引用的文稿、设定或学术源码文件，引文必须逐字出现在出处里。
 * 任何一条不成立就抛错（工具错误会回到模型，让它重新核对原文或撤销质询）。
 */
export async function verifyCitations(
  projectPath: string,
  category: ChallengeCategory,
  citations: readonly Citation[] | undefined,
  options?: VerifyCitationOptions,
): Promise<void> {
  const list = citations ?? [];
  const checklist =
    options?.kind === "academic"
      ? ACADEMIC_REVIEW_CHECKLIST
      : options?.kind === "novel"
        ? NOVEL_REVIEW_CHECKLIST
        : [...NOVEL_REVIEW_CHECKLIST, ...ACADEMIC_REVIEW_CHECKLIST];
  const rule = checklist.find(({ id }) => id === category);
  if (!rule) throw new Error("未知的质询分类");
  const needed = rule.requiredCitations;
  if (list.length < needed)
    throw new Error(
      `「${rule.label}」类质询至少要引用${needed}处原文（${
        needed === 2
          ? "矛盾的两端：正文与设定，或正文与另一处原文"
          : "正文中的问题处"
      }），并写明出处文件。`,
    );
  const distinct = new Set(
    list.map((item) => `${item.source}\u0000${normalize(item.quote)}`),
  );
  if (distinct.size < needed)
    throw new Error("引用的原文重复，请分别引用矛盾的两端。");
  for (const item of list) {
    const source = item.source.replaceAll("\\", "/").replace(/#.*$/u, "");
    if (!isAllowedCitationSource(source, options)) {
      const allowedHint =
        options?.kind === "academic"
          ? `${options.documentDir ?? DEFAULT_MANUSCRIPT_DIR}/ 下的文稿、.wordhub/bible/ 下的设定、项目内可读文件或 mount:<id>/... 挂载目录文件`
          : `${CHAPTER_PATH_PREFIX} 下的章节或 .wordhub/bible/ 下的设定文件`;
      throw new Error(`出处「${item.source}」无效：只能引用 ${allowedHint}。`);
    }
    const parts = segments(item.quote);
    if (!parts.length || parts.some((part) => part.length < MIN_QUOTE_LENGTH))
      throw new Error(
        `引文「${item.quote.slice(0, 30)}」太短，请逐字引用至少 ${MIN_QUOTE_LENGTH} 个字的原文。`,
      );
    let text: string;
    try {
      if (options?.kind === "academic" && source.startsWith("mount:")) {
        text = await readWorkspaceTextForCitation(
          projectPath,
          options.mounts ?? [],
          source,
        );
      } else {
        const target = await safeProjectTarget(projectPath, source, true);
        text = await readFile(target, "utf8");
      }
    } catch {
      throw new Error(`出处「${source}」读取失败或不存在，请核对路径。`);
    }
    const missing = missingQuotePart(text, item.quote);
    if (missing)
      throw new Error(
        `引文没有逐字出现在 ${source} 中：「${missing.slice(0, 40)}」。请重新读取该文件并逐字复制原文，或撤销这条质询。`,
      );
  }
}
