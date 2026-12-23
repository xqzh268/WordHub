/** 换行命令与三线表横线都接受可选的长度参数，会跳过空白和注释去找 “[”。 */
const TAKES_LENGTH =
  /(\\\\\*?|\\(?:top|mid|bottom)rule)((?:\s|%[^\n]*\n)*)\[(?![\s\d.\\-])([^\]]*)\]/gu;

/**
 * 行首的占位标记（如 [待补数据：…]）会被上一行的 \\ 当成长度参数，导致编译失败。
 * 给它套一层花括号，排版效果不变；真正的长度参数不动。
 */
export function guardRowPlaceholders(source: string): {
  source: string;
  changed: number;
} {
  let changed = 0;
  const result = source.replace(
    TAKES_LENGTH,
    (_match, command: string, gap: string, text: string) => {
      changed += 1;
      return `${command}${gap}{[${text}]}`;
    },
  );
  return { source: result, changed };
}
