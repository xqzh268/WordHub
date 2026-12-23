/** 界面显示的一次运行的累计用量。input 含缓存读写，否则带缓存的服务商会只剩个位数。 */
export type RunUsageTotals = {
  input: number;
  output: number;
  total: number;
  cost?: number;
};

const count = (value: unknown): number => {
  const number = Number(value ?? 0);
  return Number.isFinite(number) ? number : 0;
};

/** 一次运行会发多次模型请求，每次一条 run.usage；逐条累加，实时界面与事件回放共用。 */
export function addRunUsage(
  current: RunUsageTotals | undefined,
  usage: Record<string, unknown>,
): RunUsageTotals {
  const input =
    count(usage.input ?? usage.inputTokens) +
    count(usage.cacheRead) +
    count(usage.cacheWrite);
  const output = count(usage.output ?? usage.outputTokens);
  const cost =
    typeof usage.cost === "object" && usage.cost
      ? count((usage.cost as Record<string, unknown>).total)
      : count(usage.costUsd);
  return {
    input: (current?.input ?? 0) + input,
    output: (current?.output ?? 0) + output,
    total: (current?.total ?? 0) + count(usage.totalTokens ?? input + output),
    cost: (current?.cost ?? 0) + cost,
  };
}
