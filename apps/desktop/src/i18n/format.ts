import { getLocale, localeTag, t } from "./core";

/** 数字与日期都从这里格式化，按界面语言。 */
const options = (
  zh: Intl.DateTimeFormatOptions,
  en: Intl.DateTimeFormatOptions,
): Intl.DateTimeFormatOptions => (getLocale() === "zh" ? zh : en);

export const formatNumber = (value: number): string =>
  value.toLocaleString(localeTag());

export const formatTime = (at: number | Date): string =>
  new Date(at).toLocaleTimeString(localeTag(), {
    hour: "2-digit",
    minute: "2-digit",
    // 英文用 hour12: false 会把零点写成 24:00
    ...options({ hour12: false }, { hourCycle: "h23" }),
  });

export const formatDate = (at: string | Date): string =>
  new Date(at).toLocaleDateString(
    localeTag(),
    options({}, { dateStyle: "medium" }),
  );

const ENGLISH_DATE_TIME: Intl.DateTimeFormatOptions = {
  dateStyle: "medium",
  timeStyle: "short",
  hourCycle: "h23",
};

/** 精确到秒，用于更新记录。 */
export const formatTimestamp = (at: string | Date): string =>
  new Date(at).toLocaleString(
    localeTag(),
    options({ hour12: false }, ENGLISH_DATE_TIME),
  );

/** 精确到分。 */
export const formatDateTime = (at: string | Date): string =>
  new Date(at).toLocaleString(
    localeTag(),
    options(
      {
        year: "numeric",
        month: "numeric",
        day: "numeric",
        hour: "2-digit",
        minute: "2-digit",
      },
      ENGLISH_DATE_TIME,
    ),
  );

/** 纸面右上角的更新时间：今天只写时刻，更早只写日期。 */
export function formatUpdated(
  mtimeMs: number,
  now: number = Date.now(),
): string {
  const date = new Date(mtimeMs);
  if (date.toDateString() === new Date(now).toDateString())
    return t("{time} 更新", { time: formatTime(date) });
  return t("{date}更新", {
    date: date.toLocaleDateString(localeTag(), {
      day: "numeric",
      ...options({ month: "long" }, { month: "short" }),
    }),
  });
}

const HAN = /[\u3400-\u9fff]/gu;
const WORD =
  /\p{Script=Latin}[\p{Script=Latin}\p{M}\d]*(?:['’-][\p{Script=Latin}\p{M}\d]+)*/gu;

/** 界面上显示的字数：汉字数加英文单词数。后台核对篇幅另有口径，与此无关。 */
export const countWords = (text: string): number =>
  (text.match(HAN)?.length ?? 0) + (text.match(WORD)?.length ?? 0);

export const formatWords = (count: number): string =>
  t("{n} 字", { n: formatNumber(count) });

/** 推演一类的大额 token 数，约到万（英文到 K、M）。 */
export function formatTokens(count: number): string {
  if (count < 10_000) return String(count);
  return getLocale() === "zh"
    ? `${(count / 10_000).toFixed(1)} 万`
    : new Intl.NumberFormat("en-US", {
        notation: "compact",
        maximumFractionDigits: 1,
      }).format(count);
}

type Part = string | false | null | undefined;
const join = (parts: readonly Part[], zh: string, en: string): string =>
  parts.filter(Boolean).join(getLocale() === "zh" ? zh : en);

/** 并列的名字：“甲、乙”。 */
export const joinList = (parts: readonly Part[]) => join(parts, "、", ", ");
/** 同一行里的几个短语：“3 个人物，5 条关系”。 */
export const joinPhrases = (parts: readonly Part[]) => join(parts, "，", ", ");
/** 互不相干的几件事：“已导入 1 份；2 份已经在库里”。 */
export const joinClauses = (parts: readonly Part[]) => join(parts, "；", "; ");
/** 几个完整的句子。 */
export const joinSentences = (parts: readonly Part[]) => join(parts, "", " ");
