/** 设定集内的相对路径。模型可能写成 setting.md、bible/setting.md 或 .wordhub/bible/setting.md。 */
export const bibleRelative = (input: string): string =>
  input
    .replaceAll("\\", "/")
    .replace(/^(?:\.\/)+/u, "")
    .replace(/^\.wordhub\/bible\//u, "")
    .replace(/^bible\//u, "");

/** 设定文件相对项目根的路径。 */
export const biblePath = (input: string): string =>
  `.wordhub/bible/${bibleRelative(input)}`;
