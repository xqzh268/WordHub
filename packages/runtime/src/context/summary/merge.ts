import type { SummaryEntry, SummaryEntryKind } from "@wordhub/contracts";
import { sliceHead } from "../builder.js";
import type { SessionTurn } from "./turns.js";

export const ENTRY_TEXT_MAX_CHARS = 300;
export const ENTRY_QUOTE_MAX_CHARS = 300;
export const PROGRESS_MAX_CHARS = 600;
/** 少于这个字数的引文按短句处理。 */
const QUOTE_MIN_CHARS = 4;

export type SummaryContent = {
  coveredTurns: number;
  throughSeq: number;
  entries: SummaryEntry[];
  progress: string;
};

type NewEntry = {
  kind: SummaryEntryKind;
  text: string;
  quote: string;
  turn: number;
  replaces: string[];
};
export type SummaryOperations = {
  add: NewEntry[];
  close: string[];
  progress?: string;
};

const KINDS: readonly unknown[] = ["constraint", "decision", "open"];

const isRecord = (value: unknown): value is Record<string, unknown> =>
  Boolean(value) && typeof value === "object" && !Array.isArray(value);

const strings = (value: unknown): string[] =>
  (Array.isArray(value) ? value : [value]).flatMap((item) =>
    typeof item === "string" ? [item.trim()] : [],
  );

/** 从 start 处的 { 或 [ 找到与之配对的括号，忽略字符串里的括号。 */
export function jsonEnd(text: string, start: number): number {
  const open = text[start];
  const close = open === "[" ? "]" : "}";
  let depth = 0;
  let quoted = false;
  for (let index = start; index < text.length; index += 1) {
    const char = text[index];
    if (quoted) {
      if (char === "\\") index += 1;
      else if (char === '"') quoted = false;
    } else if (char === '"') quoted = true;
    else if (char === open) depth += 1;
    else if (char === close && --depth === 0) return index + 1;
  }
  return -1;
}

const isUsable = (value: unknown): value is Record<string, unknown> =>
  isRecord(value) &&
  (Array.isArray(value.add) ||
    Array.isArray(value.close) ||
    typeof value.progress === "string");

/** 容忍代码围栏与前后多余文字；有多个可用对象时取最后一个。 */
function findOperations(text: string): Record<string, unknown> | undefined {
  let found: Record<string, unknown> | undefined;
  let start = text.indexOf("{");
  while (start >= 0) {
    let next = start + 1;
    const end = jsonEnd(text, start);
    if (end > 0)
      try {
        const value: unknown = JSON.parse(text.slice(start, end));
        if (isUsable(value)) found = value;
        next = end;
      } catch {
        // 说明文字里的括号，继续往后找。
      }
    start = text.indexOf("{", next);
  }
  return found;
}

/** 不是合法 JSON 或没有任何可用字段时返回 undefined。 */
export function parseOperations(text: string): SummaryOperations | undefined {
  const value = findOperations(text);
  if (!value) return undefined;
  const progress =
    typeof value.progress === "string" ? value.progress.trim() : "";
  return {
    add: (Array.isArray(value.add) ? value.add : []).flatMap((item) => {
      if (
        !isRecord(item) ||
        !KINDS.includes(item.kind) ||
        typeof item.text !== "string" ||
        !item.text.trim() ||
        typeof item.quote !== "string"
      )
        return [];
      return [
        {
          kind: item.kind as SummaryEntryKind,
          text: sliceHead(item.text.trim(), ENTRY_TEXT_MAX_CHARS),
          quote: item.quote.trim(),
          turn: Number(item.turn),
          replaces: strings(item.replaces),
        },
      ];
    }),
    close: strings(value.close),
    ...(progress ? { progress: sliceHead(progress, PROGRESS_MAX_CHARS) } : {}),
  };
}

const EDGE_QUOTES = /^[\s"'“”‘’「」『』]+|[\s"'“”‘’「」『』]+$/gu;

/** “可以”“同意”这样的短句太容易碰巧命中，只在它自成一句时才算找到。 */
function locateShortQuote(source: string, quote: string): string | undefined {
  const bare = quote.replace(/^\p{P}+|\p{P}+$/gu, "");
  return bare && source.split(/[\s\p{P}]+/u).includes(bare) ? bare : undefined;
}

/** 在原文里逐字查找引文，只把换行与连续空白视为相同；返回原文里的写法。 */
export function locateQuote(source: string, quote: string): string | undefined {
  const inner = quote.replace(EDGE_QUOTES, "");
  if ([...inner].length < QUOTE_MIN_CHARS)
    return locateShortQuote(source, inner);
  for (const candidate of [quote.trim(), inner]) {
    const pattern = candidate
      .split(/\s+/u)
      .map((part) => part.replace(/[\\^$.*+?()[\]{}|]/gu, "\\$&"))
      .join("\\s+");
    const match = new RegExp(pattern, "u").exec(source)?.[0];
    if (match)
      return sliceHead(match.replace(/\r\n?/gu, "\n"), ENTRY_QUOTE_MAX_CHARS);
  }
  return undefined;
}

/** 只忽略大小写、全半角、空白与首尾标点；中间的标点可能改变含义。 */
export const normalizeText = (text: string): string =>
  text
    .normalize("NFKC")
    .toLowerCase()
    .replace(/\s+/gu, "")
    .replace(/^\p{P}+|\p{P}+$/gu, "");

type EntrySource = Pick<SummaryEntry, "text" | "quote" | "runId">;

/** 与作者作废的条目是同一件事：文本相同，或引自同一轮的同一句话。 */
export const repeatsDismissed = (
  entry: EntrySource,
  dismissed: EntrySource,
): boolean =>
  normalizeText(entry.text) === normalizeText(dismissed.text) ||
  (entry.runId === dismissed.runId &&
    normalizeText(entry.quote) === normalizeText(dismissed.quote));

export const entryNumber = (id: string): number => Number(id.slice(1)) || 0;

/** 把模型给出的操作并入摘要；turns 是本次整理的轮次，nextNumber 是下一个可用编号。 */
export function mergeOperations(
  current: SummaryContent,
  operations: SummaryOperations,
  turns: readonly SessionTurn[],
  nextNumber: number,
): { content: SummaryContent; nextNumber: number } {
  const entries = current.entries.map((entry) => ({ ...entry }));
  // 编号由程序分配，模型只可能指向整理前已有的条目。
  const existing = new Map(entries.map((entry) => [entry.id, entry]));
  let number = nextNumber;

  const replace = (ids: readonly string[], by: string) => {
    for (const id of ids) {
      const entry = existing.get(id);
      if (entry?.status !== "active" || id === by) continue;
      entry.status = "replaced";
      entry.replacedBy = by;
    }
  };

  for (const item of operations.add) {
    let turn = turns.find((candidate) => candidate.turn === item.turn);
    let quote = turn && locateQuote(turn.user, item.quote);
    if (!quote) {
      const matches = turns.flatMap((candidate) => {
        const found = locateQuote(candidate.user, item.quote);
        return found ? [{ candidate, found }] : [];
      });
      if (matches.length !== 1) continue;
      turn = matches[0]!.candidate;
      quote = matches[0]!.found;
    }
    if (!turn) continue;
    const source = { text: item.text, quote, runId: turn.runId };
    if (
      entries.some(
        (entry) =>
          entry.status === "dismissed" && repeatsDismissed(source, entry),
      )
    )
      continue;
    const same = entries.find(
      (entry) =>
        entry.status === "active" &&
        normalizeText(entry.text) === normalizeText(item.text),
    );
    if (same) {
      replace(item.replaces, same.id);
      continue;
    }
    const id = `K${number++}`;
    replace(item.replaces, id);
    entries.push({
      id,
      kind: item.kind,
      ...source,
      turn: turn.turn,
      status: "active",
    });
  }
  for (const id of operations.close) {
    const entry = existing.get(id);
    if (entry?.kind === "open" && entry.status === "active")
      entry.status = "closed";
  }

  const last = turns.at(-1);
  return {
    content: {
      coveredTurns: last?.turn ?? current.coveredTurns,
      throughSeq: last?.seq ?? current.throughSeq,
      entries,
      progress: operations.progress ?? current.progress,
    },
    nextNumber: number,
  };
}
