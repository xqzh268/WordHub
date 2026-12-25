import type { Locale } from "@wordhub/contracts";
import { EN_MESSAGES } from "./en-messages";
import { EN_UI } from "./en-ui";
import { ROLE_NAMES } from "./roles";

/** 主进程与界面共用，不依赖 React 与 window。键就是中文原句。 */
export type LocalePreference = "system" | Locale;
export type EnglishTable = Readonly<
  Record<string, string | readonly [one: string, other: string]>
>;
/** null、undefined 与 false 代入后不显示，与 JSX 里的习惯一致。 */
export type Params = Readonly<
  Record<string, string | number | null | undefined | false>
>;

let locale: Locale = "zh";
let tables: readonly EnglishTable[] = [EN_UI, EN_MESSAGES];
let version = 0;
const warned = new Set<string>();

export const getLocale = (): Locale => locale;
export const setLocale = (next: Locale): void => {
  locale = next;
};

/** 单测用自己的英文表；不传则恢复。 */
export function setEnglishTables(...next: EnglishTable[]): void {
  tables = next.length ? next : [EN_UI, EN_MESSAGES];
  version++;
}
export const englishTables = () => ({ tables, version });

export function resolveLocale(
  preference: LocalePreference,
  systemLanguage: string,
): Locale {
  if (preference !== "system") return preference;
  return /^zh\b/iu.test(systemLanguage) ? "zh" : "en";
}

/** html 与段落上的 lang 属性。 */
export const localeTag = (value: Locale = locale): "zh-CN" | "en" =>
  value === "zh" ? "zh-CN" : "en";

/** grouped 为真时，数字参数按英文习惯写千分位；中文照旧。 */
export function fill(text: string, params?: Params, grouped = false): string {
  if (!params) return text;
  return text.replace(/\{(\w+)\}/gu, (all, name: string) => {
    if (!Object.hasOwn(params, name)) return all;
    const value = params[name];
    return value === null || value === undefined || value === false
      ? ""
      : grouped && typeof value === "number"
        ? value.toLocaleString("en-US")
        : String(value);
  });
}

const NUMERIC = /^\d[\d,]*(?:\.\d+)?$/u;
const numberOf = (value: Params[string]): number | undefined => {
  if (typeof value === "number") return value;
  return typeof value === "string" && NUMERIC.test(value)
    ? Number(value.replaceAll(",", ""))
    : undefined;
};

/** 英文值写成 [单数, 复数] 时按参数 n 选，没有 n 就按第一个数字参数。 */
export function pickPlural(
  entry: EnglishTable[string],
  params: Params = {},
): string {
  if (typeof entry === "string") return entry;
  const n =
    numberOf(params.n) ??
    Object.values(params)
      .map(numberOf)
      .find((value) => value !== undefined);
  return entry[n === 1 ? 0 : 1];
}

export function english(text: string): EnglishTable[string] | undefined {
  for (const table of tables)
    if (Object.hasOwn(table, text)) return table[text];
  return undefined;
}

/** 不论界面语言，取内置角色的英文名；@ 提及两种写法都要认。 */
export const englishName = (name: string): string | undefined =>
  Object.hasOwn(ROLE_NAMES, name)
    ? ROLE_NAMES[name as keyof typeof ROLE_NAMES]
    : undefined;

/**
 * 同一个中文在两处译法不同时，键后面带说明：“目录‹章节›”。说明只用来查英文，
 * 不显示，也不能写进记录。
 */
const NOTE = /‹[^‹›]*›/gu;
const withoutNote = (text: string): string => text.replace(NOTE, "");

/** 按界面语言取句式，尚未代入参数。查不到英文时用中文。 */
export function template(text: string, params?: Params): string {
  if (locale === "zh") return withoutNote(text);
  const entry = english(text);
  if (entry !== undefined) return pickPlural(entry, params);
  if (import.meta.env?.DEV && !warned.has(text)) {
    warned.add(text);
    console.warn(`[i18n] 缺英文：${text}`);
  }
  return withoutNote(text);
}

/** 界面文案：键是中文原句，变量写成 {name}。 */
export function t(text: string, params?: Params): string {
  return fill(template(text, params), params, locale === "en");
}

/**
 * 只作标记，返回中文。用于模块顶层的常量、写进状态的说明行和抛出的报错：
 * 它们生成时还不知道（或之后会变）界面语言，显示处再用 t 或 tm。
 */
export function m(text: string, params?: Params): string {
  return fill(text, params);
}
