import { m, t, tm } from "../../i18n";

/**
 * 界面替作者写好的话。后台按中文关键词认出写章、评审、定稿等流程，
 * 所以按钮和输入框里可以显示英文，发出去的始终是这里的中文原文。
 */
export const NOVEL_STARTERS = [
  m("写一部唐代悬疑短篇，主角是个不良人"),
  m("为这本书建立人物档案"),
  m("帮我梳理第三章的节奏"),
];

export const ACADEMIC_STARTERS = [
  m("帮我梳理毕业论文的章节结构与研究主线"),
  m("起草第一章绪论：交代研究背景、问题与贡献"),
  m("整理发明专利的权利要求书与具体实施方式框架"),
  m("规划基金申请书的立项依据与研究内容"),
];

const REVIEW_NOVEL = m("请评审当前章节的一致性");
const REVIEW_ACADEMIC = m("请评审当前文稿的一致性与证据");
const FIXED = [
  ...NOVEL_STARTERS,
  ...ACADEMIC_STARTERS,
  REVIEW_NOVEL,
  REVIEW_ACADEMIC,
];

export const reviewCommand = (academic: boolean): string =>
  academic ? REVIEW_ACADEMIC : REVIEW_NOVEL;

export const finalizeCommand = (path: string): string =>
  m("定稿 {path}", { path });

/** 界面填进输入框的话：显示的文字 → 中文原文。 */
const prefilled = new Map<string, string>();
/** 登记一句填进输入框的话，返回要显示的那一份。 */
export function prefill(original: string, shown: string): string {
  if (shown !== original) prefilled.set(shown, original);
  return shown;
}

/** 填好的话发送前换回中文原文；作者接着补充的部分照原样留在后面。 */
export function toBackendCommand(text: string): string {
  const pairs = [
    ...FIXED.map((original) => [t(original), original] as const),
    ...prefilled,
  ];
  const found = pairs.find(([shown]) => text.startsWith(shown));
  return found ? found[1] + text.slice(found[0].length) : text;
}

/** 聊天记录里由界面写好的那几句，按界面语言显示；作者自己写的照原样。 */
export function commandLabel(text: string): string {
  const [first = "", ...rest] = text.split("\n");
  return [labelOf(first), ...rest].join("\n");
}

function labelOf(line: string): string {
  if (FIXED.includes(line)) return t(line);
  const path = /^定稿 (.+\.(?:md|markdown|txt|tex))$/u.exec(line)?.[1];
  if (path) return t("定稿 {path}", { path });
  return /^@评审 我打算改动.+，请核对.+里受影响的地方。$/u.test(line)
    ? tm(line)
    : line;
}
