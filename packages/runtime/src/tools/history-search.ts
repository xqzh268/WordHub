import { readdir, readFile, stat } from "node:fs/promises";
import path from "node:path";
import {
  DECISION_KIND_LABELS,
  type Event,
  type ProjectDecision,
} from "@wordhub/contracts";
import { safeProjectTarget } from "@wordhub/store";

/** 单次查找返回的字符上限（不含末尾的说明）。 */
export const HISTORY_RESULT_CHARS = 4000;
/** history.get 每次最多返回的字符数。 */
export const HISTORY_PAGE_CHARS = 8000;
const PASSAGE_CHARS = 300;
/** 同一条对话或同一个文件最多占几段，避免一篇长文占满结果。 */
const MAX_PASSAGES_PER_SOURCE = 3;
/** 得分不到最高分一成的，多半只碰巧沾到一个常用字，不列出。 */
const MIN_RELATIVE_SCORE = 0.1;
const MAX_FILES = 1000;
const MAX_FILE_BYTES = 2 * 1024 * 1024;
const TEXT_FILE = /\.(?:md|txt|tex)$/iu;

const CJK_CHAR = /^[\u3400-\u4dbf\u4e00-\u9fff]$/u;
const WORD_RUNS = /[\u3400-\u4dbf\u4e00-\u9fff]+|[a-z0-9_]+/gu;

/** 作者确认过的定稿排在同等相关的对话之前。 */
const ACTIVE_DECISION_WEIGHT = 1.25;
const DECISIONS_KEYWORD = "项目决定";

export type HistoryDocument = {
  where: string;
  text: string;
  /** 相关度的倍数，默认 1。 */
  weight?: number;
  /** 查询恰好是这个词时排在最前，不要求正文里出现。 */
  keyword?: string;
};

/** 项目决定；撤回的也能查到，但写明不再适用。 */
export const decisionDocuments = (
  decisions: readonly ProjectDecision[],
): HistoryDocument[] =>
  decisions.map(({ id, kind, text, status }) => ({
    where: `项目决定 ${id}，${status === "active" ? "作者已确认" : "已撤回，不再适用"}`,
    text: `${DECISION_KIND_LABELS[kind]}：${text}`,
    keyword: DECISIONS_KEYWORD,
    ...(status === "active" ? { weight: ACTIVE_DECISION_WEIGHT } : {}),
  }));

/**
 * 以往对话。events 按时间先后排列；excludeRunIds 是本轮自己的运行，否则总会先查到刚发出的问题。
 */
export function dialogueDocuments(
  events: readonly Event[],
  options: {
    excludeRunIds?: readonly (string | undefined)[];
    sessionTitles?: ReadonlyMap<string, string>;
  } = {},
): HistoryDocument[] {
  return events.flatMap((event) => {
    const { text } = event.payload;
    if (typeof text !== "string" || !text.trim()) return [];
    if (options.excludeRunIds?.includes(event.runId)) return [];
    const speaker =
      event.type === "chat.user_message" ? "作者" : `${event.actor.id} 的答复`;
    const session = options.sessionTitles?.get(event.sessionId);
    return [
      {
        where: [
          `对话${session ? `〈${session}〉` : ""}`,
          speaker,
          event.occurredAt.slice(0, 10),
          `seq ${event.seq}`,
        ].join("，"),
        text,
      },
    ];
  });
}

/**
 * 各目录里的现行文稿，直接读磁盘：作者在别处写好放进来的文件不会出现在事件日志里。
 * 不跟随链接，跳过隐藏目录与过大的文件。
 */
export async function manuscriptDocuments(
  projectPath: string,
  directories: readonly string[],
): Promise<HistoryDocument[]> {
  const files = new Set<string>();
  const walk = async (directory: string): Promise<void> => {
    const target = await safeProjectTarget(projectPath, directory, true).catch(
      () => undefined,
    );
    const entries = target
      ? await readdir(target, { withFileTypes: true }).catch(() => [])
      : [];
    for (const entry of entries) {
      if (entry.name.startsWith(".") || files.size >= MAX_FILES) continue;
      const relative = `${directory}/${entry.name}`;
      if (entry.isDirectory()) await walk(relative);
      else if (entry.isFile() && TEXT_FILE.test(entry.name))
        files.add(relative);
    }
  };
  for (const directory of new Set(directories)) await walk(directory);
  const documents = await Promise.all(
    [...files].map(async (where) => {
      const target = path.join(projectPath, where);
      const size = await stat(target).then(
        (info) => info.size,
        () => Number.POSITIVE_INFINITY,
      );
      if (size > MAX_FILE_BYTES) return [];
      const text = await readFile(target, "utf8").catch(() => "");
      return text.trim() ? [{ where, text }] : [];
    }),
  );
  return documents.flat();
}

/** 中文取相邻双字，英文与数字取整词；单独一个汉字保留单字。 */
export function searchTerms(text: string): string[] {
  return [...text.toLowerCase().matchAll(WORD_RUNS)].flatMap(([run]) =>
    run.length > 1 && CJK_CHAR.test(run[0]!)
      ? Array.from({ length: run.length - 1 }, (_, index) =>
          run.slice(index, index + 2),
        )
      : [run],
  );
}

/** 按句界切段；没有句读的长行（代码、表格）按字数硬切。 */
function splitPassages(text: string): string[] {
  const parts: string[] = [];
  let current = "";
  const push = () => {
    if (current.trim()) parts.push(current);
    current = "";
  };
  for (const sentence of text.split(/(?<=[。？！；\n])/u)) {
    if (current.length + sentence.length > PASSAGE_CHARS) push();
    current += sentence;
    while (current.length > PASSAGE_CHARS) {
      parts.push(current.slice(0, PASSAGE_CHARS));
      current = current.slice(PASSAGE_CHARS);
    }
  }
  push();
  return parts;
}

type Passage = {
  source: number;
  text: string;
  lower: string;
  counts: Map<string, number>;
  length: number;
};

/**
 * 段落级 BM25：命中任一词即可，按相关度排序，同分时较新的在前。
 * 每次现读现建，70 万字约 0.1 秒，因此不维护索引。
 */
export function searchPassages(
  documents: readonly HistoryDocument[],
  query: string,
): { text: string; shown: number; total: number } {
  const passages: Passage[] = documents.flatMap(({ text }, source) =>
    splitPassages(text).map((part) => {
      const terms = searchTerms(part);
      const counts = new Map<string, number>();
      for (const term of terms) counts.set(term, (counts.get(term) ?? 0) + 1);
      return {
        source,
        text: part,
        lower: part.toLowerCase(),
        counts,
        length: terms.length,
      };
    }),
  );
  const average =
    passages.reduce((sum, item) => sum + item.length, 0) /
      (passages.length || 1) || 1;
  // 段落按双字取词，单字查询（“篙”“井”）直接在原文里数。
  const countOf = (item: Passage, term: string): number =>
    CJK_CHAR.test(term)
      ? item.lower.split(term).length - 1
      : (item.counts.get(term) ?? 0);
  const scores = new Float64Array(passages.length);
  for (const term of new Set(searchTerms(query))) {
    const counts = passages.map((item) => countOf(item, term));
    const containing = counts.filter(Boolean).length;
    const idf = Math.log(
      1 + (passages.length - containing + 0.5) / (containing + 0.5),
    );
    counts.forEach((count, index) => {
      if (count)
        scores[index]! +=
          (idf * count * 2.2) /
          (count + 1.2 * (0.25 + (0.75 * passages[index]!.length) / average));
    });
  }
  passages.forEach(({ source }, index) => {
    scores[index]! *= documents[source]!.weight ?? 1;
  });
  const top = scores.reduce((a, b) => Math.max(a, b), 0);
  const cutoff = top * MIN_RELATIVE_SCORE;
  const phrase = query.replace(/[\s\p{P}]+/gu, "");
  passages.forEach(({ source }, index) => {
    const { keyword, weight = 1 } = documents[source]!;
    if (keyword && keyword === phrase) scores[index] = top + weight;
  });
  const ranked = passages
    .map((item, index) => ({ item, index }))
    .filter(({ index }) => scores[index]! > 0 && scores[index]! >= cutoff)
    .sort((a, b) => scores[b.index]! - scores[a.index]! || b.index - a.index);

  const lines: string[] = [];
  const used = new Map<number, number>();
  let length = 0;
  for (const { item } of ranked) {
    const taken = used.get(item.source) ?? 0;
    if (taken >= MAX_PASSAGES_PER_SOURCE) continue;
    const line = `【${documents[item.source]!.where}】${item.text.replace(/\s+/gu, " ").trim()}`;
    if (length + line.length + 1 > HISTORY_RESULT_CHARS) break;
    lines.push(line);
    used.set(item.source, taken + 1);
    length += line.length + 1;
  }
  return { text: lines.join("\n"), shown: lines.length, total: ranked.length };
}
