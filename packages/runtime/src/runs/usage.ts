import type { Usage } from "@earendil-works/pi-ai";
import { timestamp, type WordHubStore } from "@wordhub/store";
import type { AppendRunEvent, RunRequest } from "./run-types.js";

/** 每次模型请求记一次：用量表与界面上的本次费用都按运行逐次累加。 */
export function recordRunUsage(
  store: WordHubStore,
  request: RunRequest,
  append: AppendRunEvent,
  model: string,
  usage: Usage,
): void {
  store.recordUsage({
    runId: request.runId,
    model,
    inputTokens: usage.input,
    outputTokens: usage.output,
    costUsd: usage.cost.total,
    createdAt: timestamp(),
  });
  append(
    store,
    request,
    "run.usage",
    { type: "system", id: "usage" },
    {
      inputTokens: usage.input,
      outputTokens: usage.output,
      reasoningTokens: usage.reasoning,
      costUsd: usage.cost.total,
      usage,
    },
  );
}
