const HAN = /\p{Script=Han}/gu;
const LATIN = /\p{Script=Latin}/gu;

/** 段落按内容标语言：汉字占一成以上按中文，不到一成按英文；太短的（人名、编号）沿用界面语言。 */
export function textLang(text: string): "zh-CN" | "en" | undefined {
  const latin = text.match(LATIN)?.length ?? 0;
  const han = text.match(HAN)?.length ?? 0;
  if (han > 0 && han >= (han + latin) * 0.1) return "zh-CN";
  return latin < 20 ? undefined : "en";
}
