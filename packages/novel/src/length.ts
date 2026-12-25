/** 作者对一章字数的约定：min、max 只在作者写明时才有。 */
export type ChapterLength = { min?: number; max?: number; target: number };

const SMALLEST = 500;
const LARGEST = 30_000;

const HAN_DIGITS = "零一二三四五六七八九";
const UNITS: Record<string, number> = { 十: 10, 百: 100, 千: 1000, 万: 10000 };
const NUMERALS = "\\d零〇一二两三四五六七八九十百千万";
const NUMBER = `(?<![${NUMERALS}.])[\\d一二两三四五六七八九十](?:[${NUMERALS}.,]|\\s(?=[十百千万]))*`;
const ROUGHLY = "\\s*(?:来|多|余)?\\s*";
const LENGTH = new RegExp(
  `(?:(${NUMBER})${ROUGHLY}(?:个?字)?\\s*(?:到|至|[-~～—–－]+)\\s*)?(${NUMBER})${ROUGHLY}个?\\s*字`,
  "gu",
);

/** 逗号夹在数字中间时是千分位，不是分句。 */
const CLAUSE_BREAK = /[，。；;！？!?\n]|(?<!\d),|,(?!\d{3}(?!\d))/u;

/** 数字前出现这些词，说的是一章里的某一部分，或者全书。 */
const LOCAL = new RegExp(
  [
    "开头|开篇|开场|结尾|末尾|摘要|简介|梗概|标题|章名|对白|对话|部分|全书|整本",
    "(?<![阶手])段",
    `每节|小节|第[${NUMERALS}]+节`,
    // 市场、战场、登场这类词与分场无关
    "(?<![市现登战广立当在考操剧农赌出入商机刑法校牧马猎围官职道])场",
    // 目前、以前这类词与“前八百字”无关
    "前半|前段|(?<![目以之先此日当提空])前(?:面|约|的)*\\s*$",
    "[第每]\\s*$",
  ].join("|"),
  "u",
);
const LOCAL_AFTER =
  /^\s*(?:(?:左右|上下|以内|以上)?的(?:开头|开篇|结尾|摘要|简介|梗概|标题|对白|对话|段落|场面)|摘要|简介|梗概)/u;
/** 评价旧稿或否定某个数的分句，不是这次的目标。 */
const REJECTED =
  /太[短长少多]|不够|不足|不到|不要|只有|只写了|增加|再加|还差|(?<![特分区个差级])别(?![的人处])/u;

const FILLER = `[^${NUMERALS}]{0,4}$`;
const MIN_BEFORE = new RegExp(
  `(?:不少于|不低于|不下于|至少|最少|起码)${FILLER}`,
  "u",
);
const MAX_BEFORE = new RegExp(
  `(?:不超过|不超出|不多于|不高于|最多|至多|顶多)${FILLER}`,
  "u",
);
const MIN_AFTER = /^\s*(?:以上|起步|打底)/u;
const MAX_AFTER = /^\s*(?:以内|之内|以下|封顶|内(?![容心部]))/u;

/** 阿拉伯数字、汉字数字及两者混写：`1.5万`、`两千五百`、`一万二`。 */
function toNumber(token: string): number {
  let total = 0;
  let unit = 1;
  let current: number | undefined;
  for (const part of token
    .replace(/[,\s]/gu, "")
    .replaceAll("两", "二")
    .replaceAll("〇", "零")
    .match(/\d+(?:\.\d+)?|./gu) ?? []) {
    const size = UNITS[part];
    const digit = HAN_DIGITS.indexOf(part);
    if (/^\d/u.test(part)) current = Number(part);
    else if (size) {
      total =
        size === 10000
          ? (total + (current ?? 0)) * size
          : total + (current ?? 1) * size;
      unit = size;
      current = undefined;
    } else if (digit === 0 && current === undefined) unit = 10;
    else if (digit >= 0) current = (current ?? 0) * 10 + digit;
    else return Number.NaN;
  }
  // “一万二”“两千五”末位省略了单位
  const rest = current ?? 0;
  return Math.round(
    total + (unit > 1 && rest < 10 ? (rest * unit) / 10 : rest),
  );
}

/** “三到五千”前一个数省略了单位，与后一个数相同。 */
function rangeStart(from: string, to: string): number {
  const unit = /[百千万]/u.exec(to)?.[0];
  return unit && !/[百千万]/u.test(from) && toNumber(from) < 100
    ? toNumber(from + unit)
    : toNumber(from);
}

const inRange = (value: number): boolean =>
  value >= SMALLEST && value <= LARGEST;

const between = (first: number, second: number): ChapterLength => {
  const min = Math.min(first, second);
  const max = Math.max(first, second);
  return { min, max, target: Math.round((min + max) / 2) };
};

function lengthsInClause(clause: string): ChapterLength[] {
  if (REJECTED.test(clause)) return [];
  let end = 0;
  return [...clause.matchAll(LENGTH)].flatMap((match): ChapterLength[] => {
    const [whole, from, to = ""] = match;
    const nearby = clause.slice(end, match.index);
    end = match.index + whole.length;
    const after = clause.slice(end);
    if (LOCAL.test(clause.slice(0, match.index)) || LOCAL_AFTER.test(after))
      return [];
    // “四五千字”
    const rough = /^([一二两三四五六七八])([二三四五六七八九][百千万])$/u.exec(
      to,
    );
    const start = from ?? rough?.[1];
    if (start) {
      const last = from ? to : rough![2]!;
      const range = [rangeStart(start, last), toNumber(last)] as const;
      return range.every(inRange) ? [between(...range)] : [];
    }
    const value = toNumber(to);
    if (!inRange(value)) return [];
    if (MIN_BEFORE.test(nearby) || MIN_AFTER.test(after))
      return [{ min: value, target: value }];
    if (MAX_BEFORE.test(nearby) || MAX_AFTER.test(after))
      return [{ max: value, target: value }];
    return [{ target: value }];
  });
}

const ENGLISH_NUMBER = "(\\d{1,2}(?:,\\d{3})|\\d{3,5}|\\d{1,2}(?:\\.\\d)?k)";
const ENGLISH_LENGTH = new RegExp(
  `(at least |no less than |up to |at most |under |no more than )?(?:${ENGLISH_NUMBER}\\s*(?:-|–|to)\\s*)?${ENGLISH_NUMBER}[\\s-]*words?\\b`,
  "giu",
);
/** 说的是一章里的某一部分。 */
const ENGLISH_LOCAL =
  /\b(?:summary|abstract|opening|ending|scenes?|paragraphs?|dialogue|intro(?:duction)?|blurb|title|first|last)\b/iu;
const englishNumber = (token: string): number =>
  /k$/iu.test(token)
    ? Number(token.slice(0, -1)) * 1000
    : Number(token.replaceAll(",", ""));

/** “about 3,000 words”“2,000 to 3,000 words”“at least 4k words”。 */
function englishLength(text: string): ChapterLength | undefined {
  const match = [...text.matchAll(ENGLISH_LENGTH)].at(-1);
  if (!match || ENGLISH_LOCAL.test(text)) return undefined;
  const [, bound = "", from, to = ""] = match;
  const value = englishNumber(to);
  if (!inRange(value)) return undefined;
  if (from)
    return inRange(englishNumber(from))
      ? between(englishNumber(from), value)
      : undefined;
  if (/^(?:at least|no less)/iu.test(bound))
    return { min: value, target: value };
  return bound ? { max: value, target: value } : { target: value };
}

/** 从作者的话里找一章的字数目标；有几个时以最后一个为准，没有则返回 undefined。 */
export function parseChapterLength(text: string): ChapterLength | undefined {
  let found = englishLength(text);
  for (const clause of text
    .replace(/[０-９]/gu, (digit) =>
      String.fromCharCode(digit.charCodeAt(0) - 0xfee0),
    )
    // “不要超过”是上限，不是否定这个数
    .replace(/(?:不要|不能|不得|不可|别)(?=超过|超出|多于|少于|低于)/gu, "不")
    .split(CLAUSE_BREAK))
    for (const next of lengthsInClause(clause)) {
      // “至少三千字，最多五千字”合起来是一个范围
      const min = next.min ?? found?.min;
      const max = next.max ?? found?.max;
      const paired =
        found &&
        (found.min === undefined) !== (found.max === undefined) &&
        (next.min === undefined) !== (next.max === undefined) &&
        min !== undefined &&
        max !== undefined &&
        min < max;
      found = paired ? between(min, max) : next;
    }
  return found;
}
