import type { AgentMessage } from "@earendil-works/pi-agent-core";
import { sliceHead } from "../context/builder.js";

/** 交接要点消息的固定开头，据此在快照里认出它。 */
export const HANDOFF_PREFIX = "【文枢交接要点】";
const HANDOFF_INTRO = `${HANDOFF_PREFIX}本次运行的上下文较长，此前的查阅、思考与工具结果已整理成下面的内容，原文不再可见。请据此接着完成最初的任务，不要从头重做。`;
const WRITES_TITLE = "【已成功的写入（程序记录，不要重复执行）】";
const NO_WRITES = "（无）";
const SUMMARY_TITLE = "【前文要点】";
const RECORD_TITLE = "【操作记录（要点生成失败，由程序整理）】";

export const SUMMARY_INSTRUCTION = `[系统提示] 上下文即将用满，请把到目前为止的工作写成一份交接要点。只输出文字，不要调用工具，也不要继续原任务。

之后你只能看到最初的指令、资料和这份要点，看不到前面的工具结果与思考。后文要引用的原文、行号、内容哈希必须抄进来，写不出出处的内容不要写成已核对。前文若已有一份交接要点，把其中仍然有用的内容一并写入。

按以下小标题写：
## 任务进展
## 已核对的依据
逐条写明：路径、行号、逐字摘录、结论。
## 已完成的写入
## 未决与待核实
## 下一步`;

const WRITE_TOOLS = new Set([
  "doc.write",
  "latex.write",
  "latex.edit",
  "doc.propose",
  "bible.propose",
  "bible.edit",
  "challenge.raise",
  "challenge.reply",
  "fact.propose",
  "chapter.summarize",
]);

const IMAGE_TOKENS = 1600;
const WRITE_RESULT_CHARS = 300;
const CALL_ARGS_CHARS = 160;

type Logical = (name: string) => string;

/** 以半个 token 计：中日韩字符与全角标点每个 1 token，其余每 2 字符 1 token（代码与行号很碎）。 */
const charUnits = (code: number): number => (code >= 0x2e80 ? 2 : 1);

/** 偏保守的文本估算，用于判断何时压缩。 */
export function estimateTextTokens(text: string): number {
  let units = 0;
  for (let index = 0; index < text.length; index += 1)
    units += charUnits(text.charCodeAt(index));
  return Math.ceil(units / 2);
}

/** 取开头不超过 maxTokens 的部分。 */
export function clipTokens(text: string, maxTokens: number): string {
  const limit = Math.max(0, Math.floor(maxTokens)) * 2;
  let units = 0;
  for (let index = 0; index < text.length; index += 1) {
    units += charUnits(text.charCodeAt(index));
    if (units > limit) return sliceHead(text, index);
  }
  return text;
}

const CLIPPED =
  "\n[结果过长，已截断：本轮读取的内容快占满上下文了。需要后面的部分时，请缩小范围重新读取，每次少读几个文件]";
const MIN_RESULT_TOKENS = 200;

/** 刚得到、还没发送的工具结果超出剩余空间时截短；放得下则返回 undefined。 */
export function clipFreshResult<T extends { type: string }>(
  content: readonly T[],
  room: number,
): (T | { type: "text"; text: string })[] | undefined {
  if (contentTokens(content) <= room) return undefined;
  let left = Math.max(MIN_RESULT_TOKENS, room - estimateTextTokens(CLIPPED));
  const kept = content.map((block) => {
    if (block.type !== "text") {
      left -= IMAGE_TOKENS;
      return block;
    }
    const text = clipTokens((block as Block).text ?? "", left);
    left -= estimateTextTokens(text);
    return { type: "text" as const, text };
  });
  return [...kept, { type: "text", text: CLIPPED }];
}

type Block = { type: string; text?: string };

const contentTokens = (content: string | readonly Block[]): number =>
  typeof content === "string"
    ? estimateTextTokens(content)
    : content.reduce(
        (sum, block) =>
          sum +
          (block.type === "image"
            ? IMAGE_TOKENS
            : estimateTextTokens(block.text ?? "")),
        0,
      );

const contentText = (content: string | readonly Block[]): string =>
  typeof content === "string"
    ? content
    : content
        .flatMap((block) => (block.type === "text" ? [block.text ?? ""] : []))
        .join("\n");

export function estimateMessageTokens(message: AgentMessage): number {
  if (message.role === "assistant") {
    const text = message.content.reduce(
      (sum, block) =>
        sum +
        estimateTextTokens(
          block.type === "text"
            ? block.text
            : block.type === "thinking"
              ? block.thinking
              : block.type === "toolCall"
                ? block.name + JSON.stringify(block.arguments)
                : "",
        ),
      0,
    );
    // 思考内容可能只以密文返回，正文长度看不出它的大小
    return Math.max(text, message.usage.output);
  }
  if (message.role === "user" || message.role === "toolResult")
    return contentTokens(message.content);
  return estimateTextTokens(JSON.stringify(message));
}

/**
 * 估算下一次请求的输入：以最近一次成功回答的用量为基准，加上其后新增的消息。
 * 下标小于 usageFrom 的用量不采用；没有可用的用量时全部按文本估算。
 */
export function estimateNextInput(
  messages: readonly AgentMessage[],
  usageFrom = 0,
): number {
  let tokens = 0;
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index]!;
    if (
      index >= usageFrom &&
      message.role === "assistant" &&
      message.stopReason !== "error" &&
      message.stopReason !== "aborted"
    ) {
      const { input, cacheRead, cacheWrite, output } = message.usage;
      const prompt = input + cacheRead + cacheWrite;
      if (prompt > 0) return tokens + prompt + output;
    }
    tokens += estimateMessageTokens(message);
  }
  return tokens;
}

export function isHandoff(message: AgentMessage): boolean {
  return (
    message.role === "user" &&
    contentText(message.content).startsWith(HANDOFF_PREFIX)
  );
}

/** 最初的消息：第一条回答之前的部分，不含上一次的交接要点及其后的提醒。 */
export function initialMessages(
  messages: readonly AgentMessage[],
): AgentMessage[] {
  const end = messages.findIndex(
    (message) => message.role === "assistant" || isHandoff(message),
  );
  return messages.slice(0, end < 0 ? undefined : end);
}

/** 写入清单固定排在开头，每条一行，解析时不会与模型写的要点混淆。 */
export function buildHandoff(
  method: "summary" | "fallback",
  writes: readonly string[],
  body: string,
): AgentMessage {
  return {
    role: "user",
    content: [
      HANDOFF_INTRO,
      `${WRITES_TITLE}\n${writes.join("\n") || NO_WRITES}`,
      `${method === "summary" ? SUMMARY_TITLE : RECORD_TITLE}\n${body}`,
    ].join("\n\n"),
    timestamp: Date.now(),
  };
}

function previousHandoff(messages: readonly AgentMessage[]): {
  writes: string[];
  body: string;
} {
  const handoff = messages.find(isHandoff);
  if (handoff?.role !== "user") return { writes: [], body: "" };
  const [, writes = "", ...body] = contentText(handoff.content).split("\n\n");
  return {
    writes: writes.split("\n").filter((line) => line.startsWith("- ")),
    body: body.join("\n\n").replace(/^【[^】]*】\n/u, ""),
  };
}

/** 交接要点里给人看的部分，不含开头的说明。 */
export function handoffDetail(message: AgentMessage): string {
  return message.role === "user"
    ? contentText(message.content).slice(HANDOFF_INTRO.length).trim()
    : "";
}

const oneLine = (text: string, maxChars: number): string => {
  const line = text.replace(/\s+/gu, " ").trim();
  return line.length > maxChars ? `${sliceHead(line, maxChars)}…` : line;
};

function writeTarget(args: Record<string, unknown>): string {
  const pick = (...keys: string[]) =>
    keys
      .map((key) => args[key])
      .find((value): value is string => typeof value === "string" && !!value);
  return [
    pick("path", "chapter", "threadId", "target"),
    pick("subject", "claim"),
    pick("statement"),
  ]
    .flatMap((part) => (part ? [oneLine(part, 120)] : []))
    .join("，");
}

/** 按时间列出已成功的写入，包括上一次压缩时已经记下的。 */
export function collectWrites(
  messages: readonly AgentMessage[],
  logical: Logical,
): string[] {
  const { writes } = previousHandoff(messages);
  const args = new Map<string, Record<string, unknown>>();
  for (const message of messages) {
    if (message.role === "assistant")
      for (const block of message.content)
        if (block.type === "toolCall") args.set(block.id, block.arguments);
    if (message.role !== "toolResult") continue;
    // 部分工具把失败写在 details 里，消息本身不算错误
    const details = message.details as
      | { contentHash?: unknown; isError?: unknown }
      | undefined;
    if (message.isError || details?.isError === true) continue;
    const name = logical(message.toolName);
    if (!WRITE_TOOLS.has(name)) continue;
    const text = contentText(message.content);
    // 内容哈希只在 details 里，模型再次改写同一文件时需要它
    const hash = details?.contentHash;
    writes.push(
      `- ${name}（${writeTarget(args.get(message.toolCallId) ?? {})}）：${oneLine(text, WRITE_RESULT_CHARS)}${typeof hash === "string" && !text.includes(hash) ? `，内容哈希 ${hash}` : ""}`,
    );
  }
  return writes;
}

/** 无法请模型总结时的退路：工具调用清单加最近结果的节选，总量不超过 maxTokens。 */
export function fallbackRecord(
  messages: readonly AgentMessage[],
  maxTokens: number,
  logical: Logical,
): string {
  const calls: { id: string; line: string }[] = [];
  const results: { label: string; text: string }[] = [];
  for (const message of messages) {
    if (message.role === "assistant")
      for (const block of message.content)
        if (block.type === "toolCall")
          calls.push({
            id: block.id,
            line: `- ${logical(block.name)} ${oneLine(JSON.stringify(block.arguments), CALL_ARGS_CHARS)}`,
          });
    if (message.role !== "toolResult") continue;
    const call = [...calls]
      .reverse()
      .find((item) => item.id === message.toolCallId);
    if (call && message.isError) call.line += "（失败）";
    results.push({
      label: call?.line ?? `- ${logical(message.toolName)}`,
      text: contentText(message.content),
    });
  }

  const sections: string[] = [];
  let remaining = maxTokens;
  const add = (section: string) => {
    sections.push(section);
    remaining -= estimateTextTokens(section) + 1;
  };
  const { body } = previousHandoff(messages);
  if (body) add(`## 更早的要点（节选）\n${clipTokens(body, maxTokens * 0.3)}`);

  const kept: string[] = [];
  let callRoom = maxTokens * 0.3;
  for (const { line } of [...calls].reverse()) {
    callRoom -= estimateTextTokens(line) + 1;
    if (callRoom < 0) break;
    kept.unshift(line);
  }
  const omitted = calls.length - kept.length;
  add(
    [
      "## 做过的工具调用（按时间）",
      ...(omitted ? [`（更早的 ${omitted} 次已省略）`] : []),
      ...kept,
    ].join("\n"),
  );

  add("## 最近的工具结果节选（新的在前）");
  for (const { label, text } of results.reverse()) {
    const room = Math.min(
      maxTokens * 0.2,
      remaining - estimateTextTokens(label) - 10,
    );
    if (room < 20) break;
    const excerpt = clipTokens(text, room);
    add(
      `${label}\n${excerpt}${excerpt.length < text.length ? "…（已截断）" : ""}`,
    );
  }
  return clipTokens(sections.join("\n\n"), maxTokens);
}

export function overflowMessage(contextWindow: number): string {
  const size =
    contextWindow >= 1_000_000
      ? `${Number((contextWindow / 1_000_000).toFixed(1))}M`
      : `${Math.round(contextWindow / 1000)}K`;
  return `模型的上下文窗口（${size}）装不下这次任务，请换用窗口更大的模型或缩小任务`;
}
