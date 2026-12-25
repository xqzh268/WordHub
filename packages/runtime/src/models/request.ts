import type { Api, Model, Models, Usage } from "@earendil-works/pi-ai";
import type { ReasoningLevel } from "../types.js";
import { MODEL_MAX_RETRIES } from "./retry.js";

const REQUEST_TIMEOUT_MS = 300_000;

export type RequestModel = {
  models: Pick<Models, "completeSimple">;
  model: Model<Api>;
  reasoning: ReasoningLevel;
  priceKnown: boolean;
};

/** 后台整理用的单次请求，返回回答的文字；失败、超时或中止时抛错，已产生的用量照记。 */
export async function requestText(
  { models, model, reasoning }: RequestModel,
  input: {
    systemPrompt: string;
    prompt: string;
    signal: AbortSignal;
    onUsage: (usage: Usage) => void;
  },
): Promise<string> {
  const timeout = AbortSignal.timeout(REQUEST_TIMEOUT_MS);
  const reply = await models.completeSimple(
    model,
    {
      systemPrompt: input.systemPrompt,
      messages: [
        { role: "user", content: input.prompt, timestamp: Date.now() },
      ],
    },
    {
      reasoning: reasoning === "off" ? undefined : reasoning,
      signal: AbortSignal.any([input.signal, timeout]),
      maxRetries: MODEL_MAX_RETRIES,
    },
  );
  input.onUsage(reply.usage);
  input.signal.throwIfAborted();
  if (reply.stopReason === "error" || reply.stopReason === "aborted")
    throw new Error(
      timeout.aborted ? "整理请求超时" : reply.errorMessage || "模型请求失败",
    );
  return reply.content
    .flatMap((block) => (block.type === "text" ? [block.text] : []))
    .join("");
}
