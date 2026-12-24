/** 清单只展示来源和估算。实时事件和重放投影都经过同一份白名单。 */
export type ContextEntry = {
  id: string;
  kind: string;
  sourcePath?: string;
  estimatedTokens: number;
  tokenBudget?: number;
  includedTurns?: number;
  omittedTurns?: number;
  excerptedTurns?: number;
  /** 以下三项属于会话摘要：整理过的轮数、带入与省略的条数。 */
  coveredTurns?: number;
  entries?: number;
  omittedEntries?: number;
  truncated?: boolean;
};

const count = (raw: unknown) =>
  typeof raw === "number" && Number.isSafeInteger(raw) && raw >= 0
    ? raw
    : undefined;

export function readContextManifest(raw: unknown): ContextEntry[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  return raw.flatMap((entry): ContextEntry[] => {
    if (!entry || typeof entry !== "object") return [];
    const value = entry as Record<string, unknown>;
    const { id, kind, sourcePath } = value;
    if (typeof id !== "string" || typeof kind !== "string") return [];
    return [
      {
        id,
        kind,
        sourcePath: typeof sourcePath === "string" ? sourcePath : undefined,
        estimatedTokens: count(value.estimatedTokens) ?? 0,
        tokenBudget: count(value.tokenBudget),
        includedTurns: count(value.includedTurns),
        omittedTurns: count(value.omittedTurns),
        excerptedTurns: count(value.excerptedTurns),
        coveredTurns: count(value.coveredTurns),
        entries: count(value.entries),
        omittedEntries: count(value.omittedEntries),
        truncated: value.truncated === true ? true : undefined,
      },
    ];
  });
}
