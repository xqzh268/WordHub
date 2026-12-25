import type { AgentMessage } from "@earendil-works/pi-agent-core";
import type { Api, Message, Model, Models } from "@earendil-works/pi-ai";
import { countWords } from "@wordhub/novel";
import type { WordHubStore } from "@wordhub/store";
import { budgetedStream, budgetForRun } from "../budget/hard-limit.js";
import { contextLimits, type ModelWindow } from "../context/window.js";
import { MODEL_MAX_RETRIES } from "../models/retry.js";
import type { AppendRunEvent, RunRequest } from "../runs/run-types.js";
import { recordRunUsage } from "../runs/usage.js";
import type { AgentDefinition, ModelConfig, ReasoningLevel } from "../types.js";

/** 模型一次写一段约这么多字，按它决定切几段。 */
const PART_WORDS = 450;
const PARTS_MIN = 3;
/** 一段最多写到平均篇幅的几倍，免得前面写少了全压在最后。 */
const PART_MAX_RATIO = 1.5;
const REQUEST_TIMEOUT_MS = 180_000;
/** 任务里除正文以外的说明与要求。 */
const INSTRUCTION_CHARS = 600;
/** 扩写后的正文按目标字数的几倍留位置，含标点和写超的部分；英文按现稿的平均词长。 */
const WRITTEN_RATIO = 1.5;

const NO_TOOLS =
  "本次没有工具可用，前面关于读取和写入文件的要求不适用：资料已在下面给出，直接输出正文，不要解释。";

const REQUIREMENTS = [
  "要求：",
  "- 保留这一段的情节和次序，把一笔带过的地方写足：补上动作、对话和来回，不堆形容。",
  "- 不重复已扩写好的部分，不提前写后面几段的事。",
  "- 不新增会影响后文的人物、物证或设定。",
  "- 只输出这一段的正文，不要标题。",
].join("\n");

/** 去掉标题后按段落切开，各段字数尽量接近；段落太少时段数随之减少。 */
export function splitDraft(
  content: string,
  target: number,
): { title: string; parts: string[] } {
  const paragraphs = content
    .split(/\r?\n/u)
    .map((line) => line.trimEnd())
    .filter(Boolean);
  const title = paragraphs[0]?.startsWith("#") ? paragraphs.shift()! : "";
  const total = countWords(paragraphs.join("\n"));
  if (!total) return { title, parts: [] };
  const count = Math.max(PARTS_MIN, Math.round(target / PART_WORDS));
  const buckets: string[][] = Array.from({ length: count }, () => []);
  let before = 0;
  for (const paragraph of paragraphs) {
    const words = countWords(paragraph);
    const index = Math.floor(((before + words / 2) / total) * count);
    buckets[Math.min(count - 1, index)]!.push(paragraph);
    before += words;
  }
  return {
    title,
    parts: buckets
      .filter((bucket) => bucket.length)
      .map((bucket) => bucket.join("\n\n")),
  };
}

/** 剩下的篇幅由剩下的段平分，前面写少了后面就多分一些。 */
export function partWords(input: {
  target: number;
  parts: number;
  /** 已扩写好的段数与字数。 */
  done: number;
  written: number;
  /** 这一段现稿的字数。 */
  current: number;
}): number {
  const { target, parts, done, written, current } = input;
  return Math.max(
    current,
    Math.min(
      Math.round((target - written) / (parts - done)),
      Math.floor((target / parts) * PART_MAX_RATIO),
    ),
  );
}

/** 不变的内容在前，已扩写的部分只往后接，让各段请求能共用提示缓存。 */
export function partPrompt(input: {
  draft: string;
  target: number;
  parts: readonly string[];
  written: readonly string[];
  words: number;
}): string {
  const { draft, target, parts, written, words } = input;
  return [
    `这一章的现稿共 ${countWords(draft)} 字，要扩写到约 ${target} 字，分 ${parts.length} 段依次扩写。`,
    `全章现稿，供了解走向：\n\n${draft.trim()}`,
    `已扩写好的部分：\n\n${written.join("\n\n") || "（还没有）"}`,
    `现在扩写第 ${written.length + 1} 段，约 ${words} 字。这一段的现稿是：\n\n${parts[written.length]}`,
    REQUIREMENTS,
  ].join("\n\n");
}

/** 去掉模型多写的代码围栏和标题；没有写长时沿用现稿的这一段。 */
export function acceptPart(reply: string, current: string): string {
  const text = reply
    .trim()
    .replace(/^```[^\n]*\n([\s\S]*?)\n?```$/u, "$1")
    .trimStart()
    .replace(/^#[^\n]*(?:\n|$)/u, "")
    .trim();
  if (!text) throw new Error("模型没有写出正文");
  return countWords(text) < countWords(current) ? current : text;
}

/**
 * 项目资料的预算。补写没有压缩可用，因此正文按一个字符一个 token 从严计算，
 * 先为最后一段请求留够指令、现稿、已扩写的正文和输出，剩下的才给资料；估算口径是两个字符一个 token。
 */
export function contextBudget(
  window: ModelWindow,
  input: {
    systemPrompt: string;
    draft: string;
    parts: readonly string[];
    target: number;
  },
): number {
  const { inputLimit, initialTokens } = contextLimits(window);
  const task =
    input.systemPrompt.length +
    INSTRUCTION_CHARS +
    input.draft.length +
    input.target *
      Math.max(WRITTEN_RATIO, input.draft.length / countWords(input.draft)) +
    Math.max(...input.parts.map((part) => part.length));
  return Math.max(
    0,
    Math.min(initialTokens, Math.floor((inputLimit - task) / 2)),
  );
}

export type ChapterExpander = (input: {
  store: WordHubStore;
  /** 写手那次运行的请求，prompt 是作者本轮的指令；模型、预算与用量都随它。 */
  request: RunRequest;
  draft: string;
  target: number;
  signal: AbortSignal;
  onPart: (part: number, parts: number) => void;
}) => Promise<string>;

/** 把现稿切段，按次序逐段扩写，返回拼好的全章；任何一段失败都抛错。 */
export function createChapterExpander(deps: {
  append: AppendRunEvent;
  resolveModel: (request: RunRequest) => Promise<{
    models: Models;
    config: ModelConfig;
    definition: AgentDefinition;
    model: Model<Api>;
    reasoning: ReasoningLevel;
  }>;
  buildContext: (
    request: RunRequest,
    store: WordHubStore,
    definition: AgentDefinition,
    options: { supportsImages: boolean; maxTokens?: number },
  ) => Promise<{ messages: AgentMessage[] }>;
}): ChapterExpander {
  return async ({ store, request, draft, target, signal, onPart }) => {
    const { models, config, definition, model, reasoning } =
      await deps.resolveModel(request);
    const { title, parts } = splitDraft(draft, target);
    if (!parts.length) throw new Error("现稿没有正文");
    const systemPrompt = `${definition.systemPrompt}\n\n${NO_TOOLS}`;
    const { messages } = await deps.buildContext(
      { ...request, prompt: `作者对这一章的指令：${request.prompt}` },
      store,
      definition,
      {
        supportsImages: model.input.includes("image"),
        maxTokens:
          model.contextWindow > 0
            ? contextBudget(
                {
                  contextWindow: model.contextWindow,
                  maxOutputTokens: model.maxTokens,
                },
                { systemPrompt, draft, parts, target },
              )
            : undefined,
      },
    );
    const budget = budgetForRun(store, request);
    const stream = budget
      ? budgetedStream(models, config, budget, request.mode)
      : models.streamSimple.bind(models);

    const written: string[] = [];
    for (const current of parts) {
      signal.throwIfAborted();
      onPart(written.length + 1, parts.length);
      const words = partWords({
        target,
        parts: parts.length,
        done: written.length,
        written: countWords(written.join("\n")),
        current: countWords(current),
      });
      const reply = await stream(
        model,
        {
          systemPrompt,
          messages: [
            ...(messages as Message[]),
            {
              role: "user",
              content: partPrompt({ draft, target, parts, written, words }),
              timestamp: Date.now(),
            },
          ],
        },
        {
          reasoning: reasoning === "off" ? undefined : reasoning,
          signal: AbortSignal.any([
            signal,
            AbortSignal.timeout(REQUEST_TIMEOUT_MS),
          ]),
          maxRetries: MODEL_MAX_RETRIES,
        },
      ).result();
      recordRunUsage(store, request, deps.append, model.id, reply.usage);
      if (reply.stopReason !== "stop")
        throw new Error(
          reply.errorMessage || `模型没有写完这一段：${reply.stopReason}`,
        );
      written.push(
        acceptPart(
          reply.content
            .flatMap((block) => (block.type === "text" ? [block.text] : []))
            .join(""),
          current,
        ),
      );
    }
    return `${[title, ...written].filter(Boolean).join("\n\n")}\n`;
  };
}
