const MAX_TARGET_CHARS = 80;

const textOf = (value: unknown): string =>
  typeof value === "string" ? value.replace(/\s+/gu, " ").trim() : "";

/** 从工具参数里取出这一步的对象，供界面说明“读了什么、查了什么”；没有合适的参数时省略。 */
export function toolTarget(args: unknown): string | undefined {
  if (!args || typeof args !== "object") return undefined;
  const { query, path, chapterId, referenceId, chapter, seq } = args as Record<
    string,
    unknown
  >;
  const text = textOf(query)
    ? `“${textOf(query)}”`
    : [path, chapterId, referenceId, chapter].map(textOf).find(Boolean);
  if (!text && typeof seq === "number") return `第 ${seq} 条`;
  if (!text || text === ".") return undefined;
  return text.length > MAX_TARGET_CHARS
    ? `${text.slice(0, MAX_TARGET_CHARS)}…`
    : text;
}
