const HAN = /\p{Script=Han}/gu;
const LATIN = /\p{Script=Latin}/gu;

/** 汉字不到一成时按英文排版；太短的内容（人名、编号）不判断，沿用界面语言。 */
export function textLang(text: string): "en" | undefined {
  const latin = text.match(LATIN)?.length ?? 0;
  if (latin < 20) return undefined;
  const han = text.match(HAN)?.length ?? 0;
  return han < (han + latin) * 0.1 ? "en" : undefined;
}
