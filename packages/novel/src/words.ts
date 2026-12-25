const WORD =
  /\p{Script=Han}|[\p{Script=Latin}\d](?:[\p{Script=Latin}\p{M}\d]|['’-](?=[\p{Script=Latin}\d])|(?<=\d)[.,](?=\d))*/gu;

/** 字数：汉字逐字计，一个英文单词或一个数算一个，不计标点与空白。 */
export const countWords = (text: string): number =>
  text.match(WORD)?.length ?? 0;
