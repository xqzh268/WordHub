import type { Event } from "@wordhub/contracts";

export const EXCERPT_MAX_CHARS = 300;
export const CONCLUSION_MAX_CHARS = 600;

type Place = { line: number; excerpt: string; comment?: string };
export type LedgerDiff = {
  /** 章节里出现但台账没有的编号。 */
  missing: ({ id: string } & Place)[];
  /** 章节里标着“待登记”的论断。 */
  unregistered: Place[];
  /** 本章已了结、可能需要更正台账的质询。 */
  resolved: ChallengeThread[];
};
export type ChallengeThread = {
  threadId: string;
  claim: string;
  /** 没有结论时为空。 */
  disposition?: "accept" | "partial" | "refute";
  conclusion: string;
  /** 最后一个相关事件的序号，用来区分重名线程。 */
  seq: number;
};

// 一个大写字母、连字符、两位以上数字；前后不能连着其他字母、数字或单个连字符（UTF-8、GB-2312、WS-01）
const BEFORE = "(?<![\\w./]|(?<!-)-)";
const AFTER = "(?!\\w|-(?!-)|\\.\\d)";
const ID = "[A-Z]-\\d{2,}";
const SINGLE = new RegExp(`${BEFORE}${ID}${AFTER}`, "gu");
const RANGE = new RegExp(
  `${BEFORE}([A-Z])-(\\d{2,})\\s*(?:至|到|~|～|—{1,2}|–|-{1,3})\\s*\\1-(\\d{2,})${AFTER}`,
  "gu",
);
const RANGE_MAX = 200;
/** 参数是标签、路径或引用键的命令，里面的字样不是编号。 */
const KEY_COMMAND =
  /\\(?:label|[a-zA-Z]*ref|[a-zA-Z]*cite[a-zA-Z]*|include|input|includegraphics|url|href|path|nolinkurl)\*?(?:\[[^\]]*\])*\{[^{}]*\}/gu;
const PENDING = "待登记";

/** 按出现顺序取出文字里的编号，区间展开为逐个编号。 */
export function idsInText(text: string): string[] {
  const found: { at: number; ids: string[] }[] = [];
  const rest = text.replace(
    RANGE,
    (match, letter: string, from: string, to: string, at: number) => {
      const [first, last] = [Number(from), Number(to)];
      if (last < first || last - first >= RANGE_MAX) return match;
      found.push({
        at,
        ids: Array.from(
          { length: last - first + 1 },
          (_, index) =>
            `${letter}-${String(first + index).padStart(from.length, "0")}`,
        ),
      });
      return " ".repeat(match.length);
    },
  );
  for (const match of rest.matchAll(SINGLE))
    found.push({ at: match.index, ids: [match[0]] });
  return [
    ...new Set(
      found
        .sort((left, right) => left.at - right.at)
        .flatMap((entry) => entry.ids),
    ),
  ];
}

/**
 * 台账已登记的编号：表格中单独成格的编号，或位于标题、列表项开头的编号。
 * 只在说明文字里提到的编号不算；台账完全没有这种格式时，退回到出现即算登记。
 */
export function ledgerIds(ledger: string): Set<string> {
  const ids = new Set<string>();
  const wholeCell = new RegExp(
    `^${ID}(?:\\s*(?:至|到|~|～|—{1,2}|–|-{1,3})\\s*${ID})?$`,
    "u",
  );
  for (const line of ledger.split(/\r?\n/u)) {
    const plain = line.replace(/[*`_]/gu, "").trim();
    const labels = plain.startsWith("|")
      ? plain
          .split("|")
          .map((cell) => cell.trim())
          .filter((cell) => wholeCell.test(cell))
      : [
          new RegExp(`^(?:#+|[-+]|\\d+[.、])?\\s*(${ID})(?![\\w-])`, "u").exec(
            plain,
          )?.[1] ?? "",
        ];
    for (const label of labels) for (const id of idsInText(label)) ids.add(id);
  }
  return ids.size ? ids : new Set(idsInText(ledger));
}

function splitComment(line: string): { body: string; comment: string } {
  // 反斜杠成对出现时，后面的 % 仍是注释
  const match = /(?<!\\)(?:\\\\)*%/u.exec(line);
  if (!match) return { body: line, comment: "" };
  const at = match.index + match[0].length - 1;
  return {
    body: line.slice(0, at),
    comment: line.slice(at).replace(/^%+/u, "").trim(),
  };
}

const sentences = (text: string): string[] =>
  text.match(/[^。！？；]+[。！？；]*/gu)?.map((part) => part.trim()) ?? [];
const clip = (text: string, limit: number): string =>
  text.length > limit ? `${text.slice(0, limit - 1)}…` : text;
const tailClip = (text: string): string =>
  text.length > EXCERPT_MAX_CHARS
    ? `…${text.slice(text.length - EXCERPT_MAX_CHARS + 1)}`
    : text;

export function compareLedger(input: {
  source: string;
  ledger: string;
  threads: readonly ChallengeThread[];
}): LedgerDiff | undefined {
  const known = ledgerIds(input.ledger);
  const lines = input.source.split(/\r?\n/u).map(splitComment);
  /** 注释说明的是它前面那句：同一行没有正文时，往上找最近的正文。 */
  const commented = (index: number): string => {
    for (let at = index; at >= 0; at--) {
      const last = sentences(lines[at]!.body).filter(Boolean).at(-1);
      if (last) return tailClip(last);
    }
    return "";
  };
  // 正文里偶尔有型号之类的同形文字，只认台账或注释用过的字母和常用字母
  const letters = new Set([
    ..."CDLP",
    ...[...known].map((id) => id[0]!),
    ...lines.flatMap(({ comment }) => idsInText(comment).map((id) => id[0]!)),
  ]);

  const missing = new Map<string, LedgerDiff["missing"][number]>();
  const unregistered = new Map<string, Place>();
  const scan = (text: string, place: Place) => {
    for (const id of idsInText(text))
      if (letters.has(id[0]!) && !known.has(id) && !missing.has(id))
        missing.set(id, { id, ...place });
    // “C-28 待登记”由编号判断，不再另算一条
    const pending = text
      .split(/[，,；;。]/u)
      .some((part) => part.includes(PENDING) && !idsInText(part).length);
    if (pending) unregistered.set(`${place.line}:${place.excerpt}`, place);
  };
  for (const [index, { body, comment }] of lines.entries()) {
    const line = index + 1;
    for (const sentence of sentences(body))
      scan(sentence.replace(KEY_COMMAND, " "), {
        line,
        excerpt: clip(sentence, EXCERPT_MAX_CHARS),
      });
    if (comment)
      scan(comment, {
        line,
        excerpt: commented(index),
        comment: clip(comment, EXCERPT_MAX_CHARS),
      });
  }
  const resolved = input.threads.filter(
    ({ disposition }) => disposition === "accept" || disposition === "partial",
  );
  if (!missing.size && !unregistered.size && !resolved.length) return undefined;
  return {
    missing: [...missing.values()],
    unregistered: [...unregistered.values()],
    resolved,
  };
}

/** 从事件整理质询线程；给出章节路径时只留 target、path 或 citations 指向它的线程。 */
export function challengeThreads(
  events: readonly Pick<Event, "seq" | "type" | "payload">[],
  chapter?: string,
): ChallengeThread[] {
  const threads = new Map<
    string,
    ChallengeThread & { related: boolean; replies: string[] }
  >();
  for (const { seq, type, payload } of events) {
    const threadId = payload.threadId;
    if (typeof threadId !== "string") continue;
    if (type === "challenge.raise") {
      const previous = threads.get(threadId);
      const about = JSON.stringify([
        payload.target,
        payload.path,
        payload.citations,
      ]).replaceAll("\\\\", "/");
      threads.set(threadId, {
        threadId,
        claim: clip(String(payload.claim ?? ""), CONCLUSION_MAX_CHARS),
        conclusion: "",
        seq,
        related:
          !chapter || Boolean(previous?.related) || about.includes(chapter),
        replies: previous?.replies ?? [],
      });
      continue;
    }
    const thread = threads.get(threadId);
    if (!thread) continue;
    if (type === "challenge.reply") {
      if (typeof payload.text === "string") thread.replies.push(payload.text);
      if (
        payload.disposition === "accept" ||
        payload.disposition === "partial" ||
        payload.disposition === "refute"
      )
        thread.disposition = payload.disposition;
    } else if (type === "escalation.resolved")
      thread.disposition = payload.decision === "accept" ? "accept" : "refute";
    else continue;
    thread.seq = seq;
  }
  return [...threads.values()].flatMap(({ related, replies, ...thread }) =>
    related
      ? [
          {
            ...thread,
            // 最后的答复最接近结论，超长时舍弃前面的
            conclusion: clip(
              [...replies].reverse().join("\n") || thread.claim,
              CONCLUSION_MAX_CHARS,
            ),
          },
        ]
      : [],
  );
}
