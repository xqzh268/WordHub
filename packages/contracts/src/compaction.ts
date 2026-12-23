const tokens = (value: unknown): string => {
  const number = Math.max(0, Number(value) || 0);
  const tenThousands = (number / 10_000).toFixed(1);
  return number < 10_000
    ? String(Math.round(number))
    : `${tenThousands.replace(/\.0$/u, "")} 万`;
};

/** run.context_compacted 事件在聊天里的说明，实时界面与事件回放共用。 */
export function contextCompactedNotice(payload: {
  method?: unknown;
  beforeTokens?: unknown;
  afterTokens?: unknown;
  summary?: unknown;
}): { text: string; detail?: string } {
  const action =
    payload.method === "fallback"
      ? "已改用操作记录继续"
      : "已把前面的查阅整理成要点继续";
  return {
    text: `上下文较长，${action}（约 ${tokens(payload.beforeTokens)} → ${tokens(payload.afterTokens)} token）`,
    ...(typeof payload.summary === "string" && payload.summary
      ? { detail: payload.summary }
      : {}),
  };
}
