import { readFile } from "node:fs/promises";
import { contentHash, safeProjectTarget } from "@wordhub/store";

export type TextEdit = { old: string; new: string };
export type EditToolInput = {
  path: string;
  expectedHash: string;
  edits: TextEdit[];
};

const toLf = (text: string): string => text.replaceAll("\r\n", "\n");

/** 统一换行后的下标 → 原文下标。 */
function originalIndex(source: string): (index: number) => number {
  const breaks: number[] = [];
  for (
    let at = source.indexOf("\r\n");
    at >= 0;
    at = source.indexOf("\r\n", at + 2)
  )
    breaks.push(at - breaks.length);
  return (index) => {
    let low = 0;
    let high = breaks.length;
    while (low < high) {
      const middle = (low + high) >> 1;
      if (breaks[middle]! < index) low = middle + 1;
      else high = middle;
    }
    return index + low;
  };
}

/** 重叠的出现也分别计数，否则会漏掉“改哪一处都行”的歧义。 */
function occurrences(source: string, text: string): number[] {
  const found: number[] = [];
  for (
    let at = source.indexOf(text);
    at >= 0;
    at = source.indexOf(text, at + 1)
  )
    found.push(at);
  return found;
}

/**
 * 把若干处“原文 → 新文”套用到 source。每处原文必须恰好出现一次且互不重叠，
 * 全部成立才返回新内容。只有换行写法可以不同，写回时沿用文件原有的换行。
 */
export function applyEdits(source: string, edits: readonly TextEdit[]): string {
  const text = toLf(source);
  const crlf = source.length - text.length;
  const newline = crlf * 2 > text.split("\n").length - 1 ? "\r\n" : "\n";
  const problems: string[] = [];
  const spans: { no: number; start: number; end: number; text: string }[] = [];
  edits.forEach((edit, index) => {
    const no = index + 1;
    const before = toLf(edit.old);
    const after = toLf(edit.new);
    if (!before) {
      problems.push(`第 ${no} 处：原文为空`);
      return;
    }
    if (before === after) {
      problems.push(`第 ${no} 处：原文与新文相同`);
      return;
    }
    const found = occurrences(text, before);
    if (found.length !== 1) {
      problems.push(
        `第 ${no} 处：${found.length ? `原文出现了 ${found.length} 次` : "没有找到原文"}`,
      );
      return;
    }
    const start = found[0]!;
    spans.push({ no, start, end: start + before.length, text: after });
  });
  spans.sort((left, right) => left.start - right.start);
  let reach = spans[0];
  for (const span of spans.slice(1)) {
    if (reach && span.start < reach.end)
      problems.push(
        `第 ${Math.min(reach.no, span.no)} 处与第 ${Math.max(reach.no, span.no)} 处：原文重叠，请合并成一处`,
      );
    if (!reach || span.end > reach.end) reach = span;
  }
  if (problems.length)
    throw new Error(
      `没有修改文件，以下各处有问题：\n${problems.join("\n")}\n原文必须与文件逐字一致，并且只出现一次；请多带几行上下文后重新提交全部修改。`,
    );

  const original = originalIndex(source);
  const parts: string[] = [];
  let cursor = 0;
  for (const span of spans) {
    parts.push(
      source.slice(cursor, original(span.start)),
      span.text.replaceAll("\n", newline),
    );
    cursor = original(span.end);
  }
  return parts.join("") + source.slice(cursor);
}

/** 读取现有文件、核对哈希并套用修改，不写入。审批预览与实际写入共用。 */
export async function editFile(
  projectPath: string,
  relativePath: string,
  input: Pick<EditToolInput, "expectedHash" | "edits">,
): Promise<{ previous: string; content: string }> {
  const target = await safeProjectTarget(projectPath, relativePath, true);
  const data = await readFile(target).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== "ENOENT") throw error;
    throw new Error(
      `文件不存在：${relativePath}。局部修改只能用于已有文件，新建请用整篇写入的工具（latex.write 或 bible.propose）。`,
    );
  });
  if (contentHash(data) !== input.expectedHash)
    throw new Error(
      `文件内容与读取时不一致：${relativePath}。请重新读取，再按最新内容和哈希修改。`,
    );
  const previous = data.toString("utf8");
  // 解码有损时写回会破坏没改的部分
  if (!Buffer.from(previous, "utf8").equals(data))
    throw new Error(`文件不是 UTF-8 编码，不能局部修改：${relativePath}`);
  return { previous, content: applyEdits(previous, input.edits) };
}
