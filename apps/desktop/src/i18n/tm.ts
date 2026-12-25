import { parseChapterNumber } from "@wordhub/novel";
import {
  type EnglishTable,
  english,
  englishName,
  englishTables,
  fill,
  getLocale,
  m,
  pickPlural,
  t,
} from "./core";

const HAN = /\p{Script=Han}/u;
const ORDINAL =
  /^第\s*([零〇一二两三四五六七八九十百千万\d]+)\s*([章回节])(?=$|[\s·:：《])/u;
/** 固定文字太少的句式（如“{a}：{b}”）什么都能套上，不参与匹配。 */
const MIN_FIXED = 2;
const CACHE_LIMIT = 2000;
const HIDDEN = m("[已隐藏]");

type Pattern = {
  /** 以占位符开头。 */
  leading: boolean;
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
      // rich 的标签与带说明的键只用于界面，后台文字里不会有
      if (!/\{\w+\}/u.test(key) || /<\d+>|‹/u.test(key)) return [];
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
          leading: !fixed[0],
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

/** “5,000 字”；上万的 token 数后台写成“12.3 万”。 */
function quantity(text: string): string | undefined {
  const words = /^([\d,]+) 字$/u.exec(text);
  if (words) return t("{n} 字", { n: words[1] });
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
    // 句首的变量不会是空的；空的说明前面的主语被拆走了
    if (!match || (pattern.leading && !match[1])) continue;
    const params: Record<string, string> = {};
    pattern.names.forEach((name, index) => {
      params[name] = captured(match[index + 1]!);
    });
    return fill(pickPlural(pattern.entry, params), params);
  }
  return undefined;
}

/**
 * 占位符里的内容再翻一次，“甲、乙”这样的列表逐项翻。前后空格是中文排版用的，去掉。
 * 认不出的中文多半是作者写的，连标点一起照原样留下。
 */
function captured(text: string): string {
  const body = text.trim();
  if (/^\d{4,}$/u.test(body)) return Number(body).toLocaleString("en-US");
  if (!HAN.test(body)) return body.replaceAll("、", ", ").replace(/…+$/u, "…");
  const whole = lookup(body);
  if (whole !== undefined) return whole;
  const items = body.split("、");
  const shown = items.map((item) => lookup(item) ?? item);
  return shown.some((item, index) => item !== items[index])
    ? shown.join(", ")
    : body;
}

/** 整句查不到时，再试试只差句末句号的写法。 */
function exact(text: string): string | undefined {
  const entry = english(text);
  if (entry !== undefined) return pickPlural(entry);
  const sentence = english(`${text}。`);
  return sentence && pickPlural(sentence).replace(/\.$/u, "");
}

const ONE_SENTENCE = /^[^。；\n]*$/u;
const ANYTHING = /^/u;
/** 几段认得出的文字用标点接起来，写不成固定句式，按标点拆开再翻。 */
function framed(text: string, tail: RegExp): string | undefined {
  // 原因：服务商返回的话
  const colon = /^([^：。；\n]+)：([\s\S]+)$/u.exec(text);
  if (colon && tail.test(colon[2]!)) {
    const head = single(colon[1]!);
    if (head !== undefined) return `${head}: ${captured(colon[2]!)}`;
  }
  // 原因（HTTP 401）
  const paren = /^([^（）]+)（(.+)）$/u.exec(text);
  if (paren) {
    const head = HAN.test(paren[1]!) ? single(paren[1]!) : paren[1]!;
    if (head !== undefined) return `${head.trim()} (${captured(paren[2]!)})`;
  }
  return undefined;
}

/** 前面是文件位置：“a.tex:12 原因”“C:/…/AGENT.md: 原因”；没有行号时只隔一个空格。 */
const WITH_LINE = /^([^。；\n]*?\.\w+(?::\d+|:)) (.+)$/u;
const WITH_SPACE = /^([^。；\n]*?\.\w+) (.+)$/u;
function located(text: string, form: RegExp): string | undefined {
  const file = form.exec(text);
  const reason = file && single(file[2]!);
  return reason ? `${file[1]} ${reason}` : undefined;
}

/** 任务行“写手 · 撰写”：前面是角色，后面是动作。“调研”两样都是，靠位置分。 */
function taskLine(text: string): string | undefined {
  const match = /^(.+) · (\S+)$/u.exec(text);
  const action = match && english(match[2]!);
  if (!match || typeof action !== "string") return undefined;
  return `${lookup(match[1]!) ?? match[1]} · ${action}`;
}

function single(text: string): string | undefined {
  // 后台说到“编辑”都是指角色，不是按钮
  const role = englishName(text);
  if (role !== undefined) return role;
  return (
    exact(text) ??
    ordinal(text) ??
    quantity(text) ??
    located(text, WITH_LINE) ??
    byPattern(text, "strict") ??
    byPattern(`${text}。`, "strict") ??
    located(text, WITH_SPACE) ??
    framed(text, ONE_SENTENCE)
  );
}

/** 一段文字由几句拼成时逐句翻，相邻几句合起来是一个键的优先。 */
function bySentence(text: string): { text: string; complete: boolean } | null {
  const parts = [...text.matchAll(/([\s\S]*?)(。| · |；|\n|$)/gu)]
    .map((match) => ({ body: match[1]!, end: match[2]! }))
    .filter(({ body, end }) => body || end);
  if (!parts[0]?.end) return null;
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
      // “……。；……”拆出的空段：前一句已经收住，不再留分号
      output += body || end !== "；" ? body + end : "";
      if (HAN.test(body)) complete = false;
      next = index + 1;
    }
    index = next;
  }
  return hits ? { text: output.trimEnd().replace(/;$/u, ""), complete } : null;
}

function translate(text: string): string | undefined {
  const direct = taskLine(text) ?? single(text);
  if (direct !== undefined) return direct;
  const sentences = bySentence(text);
  if (sentences?.complete) return sentences.text;
  return byPattern(text, "loose") ?? framed(text, ANYTHING) ?? sentences?.text;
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
  // 服务商的原话里会夹着抹掉密钥后的记号
  const shown = text.replaceAll(HIDDEN, () => t(HIDDEN));
  return HAN.test(shown) ? (lookup(shown) ?? shown) : captured(shown);
}

/** 只换章号：“第三章 坊门”显示为 “Chapter 3 坊门”，章名是作者的，不翻译。 */
export function chapterText(label: string): string {
  if (getLocale() === "zh") return label;
  return ordinal(label) ?? label;
}
