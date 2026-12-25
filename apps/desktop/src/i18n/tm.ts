import { parseChapterNumber } from "@wordhub/novel";
import {
  type EnglishTable,
  english,
  englishName,
  englishTables,
  fill,
  getLocale,
  pickPlural,
} from "./core";

const HAN = /\p{Script=Han}/u;
const ORDINAL =
  /^第\s*([零〇一二两三四五六七八九十百千万\d]+)\s*([章回节])(?=$|[\s·:：《])/u;
/** 固定文字太少的句式（如“{a}：{b}”）什么都能套上，不参与匹配。 */
const MIN_FIXED = 2;
const CACHE_LIMIT = 2000;

type Pattern = {
  names: string[];
  /** 占位符里不含句号、分号与换行，避免一个句式吞掉后面几句。 */
  strict: RegExp;
  loose: RegExp;
  entry: EnglishTable[string];
};

let patterns: Pattern[] = [];
let cache = new Map<string, string | undefined>();
let builtFor = -1;

const escapeRegExp = (value: string): string =>
  value.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");

function refresh(): void {
  const { tables, version } = englishTables();
  if (version === builtFor) return;
  builtFor = version;
  cache = new Map();
  patterns = tables
    .flatMap((table) => Object.entries(table))
    .flatMap(([key, entry]) => {
      // rich 的标签只用于排版，后台文字里不会有
      if (!/\{\w+\}/u.test(key) || /<\d+>/u.test(key)) return [];
      const parts = key.split(/\{(\w+)\}/u);
      const fixed = parts.filter((_, index) => index % 2 === 0);
      const weight = fixed.join("").trim().length;
      if (weight < MIN_FIXED || !fixed.some((part) => HAN.test(part)))
        return [];
      const build = (hole: string) =>
        new RegExp(`^${fixed.map(escapeRegExp).join(hole)}$`, "u");
      return [
        {
          weight,
          names: parts.filter((_, index) => index % 2 === 1),
          strict: build("([^。；\\n]*?)"),
          loose: build("([\\s\\S]*?)"),
          entry,
        },
      ];
    })
    .sort((a, b) => b.weight - a.weight);
}

function ordinal(text: string): string | undefined {
  const match = ORDINAL.exec(text);
  const number = match ? parseChapterNumber(match[1]!) : undefined;
  if (!match || number === undefined) return undefined;
  const unit = match[2] === "节" ? "Section" : "Chapter";
  return `${unit} ${number}${text.slice(match[0].length)}`;
}

/** 后台把上万的 token 数写成“12.3 万”。 */
function tenThousands(text: string): string | undefined {
  const match = /^(\d+(?:\.\d+)?)\s*万$/u.exec(text);
  return match
    ? new Intl.NumberFormat("en-US", {
        notation: "compact",
        maximumFractionDigits: 1,
      }).format(Number(match[1]) * 10_000)
    : undefined;
}

function byPattern(text: string, kind: "strict" | "loose"): string | undefined {
  for (const pattern of patterns) {
    const match = pattern[kind].exec(text);
    if (!match) continue;
    const params: Record<string, string> = {};
    pattern.names.forEach((name, index) => {
      params[name] = captured(match[index + 1]!);
    });
    return fill(pickPlural(pattern.entry, params), params);
  }
  return undefined;
}

/** 占位符里的内容再翻一次；“甲、乙”这样的列表逐项翻。 */
function captured(text: string): string {
  const body = text.trim();
  if (!body || !HAN.test(body)) return text;
  const whole = lookup(body);
  if (whole !== undefined) return text.replace(body, () => whole);
  if (!body.includes("、")) return text;
  const items = body.split("、").map((item) => lookup(item) ?? item);
  return items.join("、") === body ? text : items.join(", ");
}

function single(text: string): string | undefined {
  // 后台说到“编辑”都是指角色，不是按钮
  const role = englishName(text);
  if (role !== undefined) return role;
  const entry = english(text);
  if (entry !== undefined) return pickPlural(entry);
  return ordinal(text) ?? tenThousands(text) ?? byPattern(text, "strict");
}

/** 一段文字由几句拼成时逐句翻，相邻几句合起来是一个键的优先。 */
function bySentence(text: string): { text: string; complete: boolean } | null {
  const parts = [...text.matchAll(/([\s\S]*?)(。| · |；|\n|$)/gu)]
    .map((match) => ({ body: match[1]!, end: match[2]! }))
    .filter(({ body, end }) => body || end);
  if (parts.length < 2) return null;
  const joined = (from: number, to: number) =>
    parts
      .slice(from, to)
      .map(({ body, end }) => body + end)
      .join("");
  let output = "";
  let complete = true;
  let hits = 0;
  for (let index = 0; index < parts.length; ) {
    let next = 0;
    for (let to = parts.length; to > index && !next; to--) {
      const { end } = parts[to - 1]!;
      const source = joined(index, to);
      const full = single(source);
      const bare =
        full === undefined && end
          ? single(source.slice(0, -end.length))
          : undefined;
      if (full === undefined && bare === undefined) continue;
      next = to;
      hits++;
      output += full ?? bare;
      if (full !== undefined) output += end === "。" ? " " : "";
      else if (end === "。") output += /[.!?]$/u.test(bare!) ? " " : ". ";
      else output += end === "；" ? "; " : end;
    }
    if (!next) {
      const { body, end } = parts[index]!;
      output += body + end;
      if (HAN.test(body)) complete = false;
      next = index + 1;
    }
    index = next;
  }
  return hits ? { text: output.trimEnd(), complete } : null;
}

function translate(text: string): string | undefined {
  const direct = single(text);
  if (direct !== undefined) return direct;
  const sentences = bySentence(text);
  if (sentences?.complete) return sentences.text;
  return byPattern(text, "loose") ?? sentences?.text;
}

function lookup(text: string): string | undefined {
  if (cache.has(text)) return cache.get(text);
  const result = translate(text);
  if (cache.size >= CACHE_LIMIT) cache.clear();
  cache.set(text, result);
  return result;
}

/** 翻译后台传来的中文（报错、说明行、任务名等）；认不出的原样返回。 */
export function tm(text: string): string {
  if (getLocale() === "zh" || !HAN.test(text)) return text;
  refresh();
  return lookup(text) ?? text;
}

/** 只换章号：“第三章 坊门”显示为 “Chapter 3 坊门”，章名是作者的，不翻译。 */
export function chapterText(label: string): string {
  if (getLocale() === "zh") return label;
  return ordinal(label) ?? label;
}
