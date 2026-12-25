import {
  type ChapterLength,
  chapterNumberFromName,
  chapterOrdinal,
  chapterPathLabel,
  formatChapterNumber,
} from "@wordhub/novel";
import type { QualityNotice } from "./quality.js";

export type ChapterLengthPayload = ChapterLength & {
  path: string;
  words: number;
  status: "expanding" | "met" | "short" | "over";
  /** 正在补写第几段、共几段，仅 expanding 时有。 */
  part?: number;
  parts?: number;
  /** 补写前的字数，补写写入后才有。 */
  from?: number;
  /** 没有补够的原因。 */
  reason?: string;
};

const count = (value: unknown): number => Math.max(0, Number(value) || 0);
const shown = (value: unknown): string => count(value).toLocaleString("en-US");

function chapterLabel(path: unknown): string {
  if (typeof path !== "string" || !path) return "本章";
  const number = chapterNumberFromName(path);
  return number && number <= 9999
    ? chapterOrdinal(formatChapterNumber(number))
    : `${chapterPathLabel(path)} `;
}

/** 同一次工作流、同一章的说明在聊天里只占一行，后来的替换先前的。 */
export const chapterLengthId = (runId: unknown, path: unknown): string =>
  `length_${runId}_${path}`;

/** chapter.length_checked 事件在聊天里的说明，实时界面与事件回放共用；字段未经校验。 */
export function chapterLengthNotice(payload: {
  [K in keyof ChapterLengthPayload]?: unknown;
}): QualityNotice {
  const chapter = chapterLabel(payload.path);
  const words = shown(payload.words);
  const min = count(payload.min);
  const max = count(payload.max);
  const goal =
    min && max
      ? `${shown(min)} 到 ${shown(max)} 字`
      : min
        ? `不少于 ${shown(min)} 字`
        : max
          ? `${shown(max)} 字以内`
          : `约 ${shown(payload.target)} 字`;
  switch (payload.status) {
    case "expanding":
      return {
        text: `${chapter}现有 ${words} 字，目标${goal}，正在补写第 ${shown(payload.part)} 段，共 ${shown(payload.parts)} 段`,
      };
    case "met":
      return {
        text: count(payload.from)
          ? `${chapter}共 ${words} 字，达到约定（${goal}），由 ${shown(payload.from)} 字补写而来`
          : `${chapter}共 ${words} 字，达到约定（${goal}）`,
      };
    case "over":
      return {
        text: `${chapter}共 ${words} 字，超过约定的 ${goal}`,
        tone: "warn",
      };
    default: {
      const least = min && !max ? ` ${shown(min)} 字` : goal;
      return {
        text:
          typeof payload.reason === "string" && payload.reason
            ? `${chapter}共 ${words} 字，仍少于约定的${least}（${payload.reason}）`
            : `${chapter}共 ${words} 字，仍少于约定的${least}`,
        tone: "warn",
      };
    }
  }
}
