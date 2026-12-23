import { setTimeout as sleep } from "node:timers/promises";
import {
  Agent,
  type AgentEvent,
  type AgentMessage,
  type AgentOptions,
  type AgentTool,
} from "@earendil-works/pi-agent-core";
import {
  type Api,
  isContextOverflow,
  isRetryableAssistantError,
  type Model,
  type Models,
} from "@earendil-works/pi-ai";
import { MODEL_MAX_RETRIES, STREAM_MAX_RETRIES } from "../models/retry.js";
import type { ReasoningLevel, RuntimeStreamEvent } from "../types.js";
import {
  buildHandoff,
  clipFreshResult,
  collectWrites,
  estimateNextInput,
  fallbackRecord,
  handoffDetail,
  initialMessages,
  isHandoff,
  overflowMessage,
  SUMMARY_INSTRUCTION,
} from "./compaction.js";
import { resumeTools } from "./resume-tools.js";

/** 剩这么多轮工具调用时提醒模型收尾。 */
const TURN_NOTICE = 5;

const turnNotice = (left: number): AgentMessage => ({
  role: "user",
  content: `[系统提示] 本次任务还剩 ${left} 轮工具调用，用完会被强制中止。请停止查阅，用已有资料完成交付：需要写入的现在就写（同一轮可以发起多个工具调用），最后一轮留给总结，说明没做完或待核实的部分。`,
  timestamp: Date.now(),
});

export type PiAgentHostOptions = {
  models: Models;
  streamFn?: AgentOptions["streamFn"];
  model: Model<Api>;
  reasoning: ReasoningLevel;
  systemPrompt: string;
  tools?: AgentTool[];
  getApiKey?: AgentOptions["getApiKey"];
  beforeToolCall?: AgentOptions["beforeToolCall"];
  maxTurns?: number;
  /** 单次模型请求遇到限流、5xx或断线时的重试次数，默认MODEL_MAX_RETRIES；为0时断流也不重发。 */
  maxRetries?: number;
  /** 断流重发前的首次等待，之后翻倍。 */
  streamRetryDelayMs?: number;
  /** 服务商的错误文本可能回显密钥；在它进入事件、数据库和界面之前处理。 */
  redactError?: (text: string) => string;
  onCheckpoint?: (messages: AgentMessage[]) => void | Promise<void>;
  transformContext?: AgentOptions["transformContext"];
  /** 下一次输入达到 compactAt 时整理成要点再继续；不传则不压缩。 */
  compaction?: {
    compactAt: number;
    /** 单次输入不得超过的量，余下的留给回答与要点。 */
    inputLimit: number;
    contextWindow: number;
  };
  emit: (event: RuntimeStreamEvent) => void | Promise<void>;
};

export class PiRunError extends Error {
  constructor(
    message: string,
    readonly aborted = false,
  ) {
    super(message);
    this.name = "PiRunError";
  }
}

/** provider使用安全别名；权限和产品事件只使用AGENT.md里的逻辑名。 */
export class PiAgentHost {
  private readonly agent: Agent;
  private readonly logicalNames = new Map<string, string>();
  private aborted = false;
  private readonly replayController = new AbortController();
  /** 当前这一轮是否已开始收到回答，以及已输出的正文长度。 */
  private streamStarted = false;
  private turnText = 0;
  private turns = 0;
  private turnNoticed = false;
  private readonly agentOptions: AgentOptions;
  private compactPending = false;
  /** 上次压缩后的估算大小；没有明显增长时不再压缩。 */
  private compactedTokens?: number;
  /** 上次超限恢复后还没有成功的请求。 */
  private overflowed = false;
  /** 从这个下标起的回答，其用量可用来估算下一次输入。 */
  private usageFrom = 0;

  constructor(private readonly options: PiAgentHostOptions) {
    const tools = (options.tools ?? []).map((tool) => {
      const alias = tool.name.replaceAll(".", "_");
      if (!/^[a-zA-Z0-9_-]{1,64}$/u.test(alias))
        throw new Error(`工具别名无效：${tool.name}`);
      if (this.logicalNames.has(alias))
        throw new Error(
          `工具别名冲突：${tool.name} / ${this.logicalNames.get(alias)}`,
        );
      this.logicalNames.set(alias, tool.name);
      return { ...tool, name: alias };
    });
    const stream =
      options.streamFn ?? options.models.streamSimple.bind(options.models);
    const maxRetries = options.maxRetries ?? MODEL_MAX_RETRIES;
    this.agentOptions = {
      initialState: {
        model: options.model,
        thinkingLevel: options.reasoning,
        systemPrompt: options.systemPrompt,
        tools,
      },
      streamFn: (model, context, streamOptions) =>
        stream(model, context, { ...streamOptions, maxRetries }),
      getApiKey: options.getApiKey,
      transformContext: options.transformContext,
      toolExecution: "sequential",
    };
    this.agent = new Agent({
      ...this.agentOptions,
      beforeToolCall: async (context, signal) =>
        options.beforeToolCall?.(
          {
            ...context,
            toolCall: {
              ...context.toolCall,
              name: this.logical(context.toolCall.name),
            },
          },
          signal,
        ),
      // 一轮可以并行读很多文件，等这一轮结束再压缩就来不及了
      afterToolCall: async ({ result }) => {
        if (!options.compaction) return undefined;
        const content = clipFreshResult(
          result.content,
          options.compaction.inputLimit -
            estimateNextInput(this.agent.state.messages, this.usageFrom),
        );
        return content && { content };
      },
      finishTurn: async (turn) => {
        await options.onCheckpoint?.(this.agent.state.messages);
        // 失败的请求会重发，不占轮数
        if (["error", "aborted"].includes(turn.message.stopReason)) return;
        this.overflowed = false;
        if (!turn.message.content.some((block) => block.type === "toolCall"))
          return;
        this.turns += 1;
        const maxTurns = options.maxTurns ?? 20;
        if (this.turns >= maxTurns)
          throw new PiRunError("已达到Agent的最大工具轮数，请缩小任务后重试");
        // 模型不知道有轮数上限，常把轮数全花在查资料上，到头来什么都没交付
        const notice = Math.min(TURN_NOTICE, Math.floor(maxTurns / 2));
        if (maxTurns - this.turns === notice) {
          this.agent.steer(turnNotice(notice));
          this.turnNoticed = true;
        }
        if (this.shouldCompact()) {
          this.compactPending = true;
          return { action: "end" };
        }
      },
    });
    this.agent.subscribe((event) => this.forward(event, options.emit));
  }

  async prompt(prompt: string | AgentMessage[]): Promise<void> {
    if (typeof prompt === "string") await this.agent.prompt(prompt);
    else await this.agent.prompt(prompt);
    await this.settle();
  }
  async continue(): Promise<void> {
    if (!this.compactPending) await this.agent.continue();
    await this.settle();
  }

  /** 处理断流与压缩，直到运行真正结束。 */
  private async settle(): Promise<void> {
    for (;;) {
      await this.retryBrokenStream();
      const reason = this.compactionReason();
      if (!reason || !(await this.compact(reason))) break;
      await this.agent.continue();
    }
    this.checkTerminal();
  }

  private shouldCompact(): boolean {
    const { compaction } = this.options;
    if (!compaction) return false;
    const tokens = estimateNextInput(this.agent.state.messages, this.usageFrom);
    return (
      tokens >= compaction.compactAt &&
      (this.compactedTokens === undefined ||
        tokens >= this.compactedTokens + compaction.compactAt * 0.25)
    );
  }

  private compactionReason(): "threshold" | "overflow" | undefined {
    const { compaction } = this.options;
    if (!compaction || this.replayController.signal.aborted) return undefined;
    if (this.compactPending) return "threshold";
    const messages = this.agent.state.messages;
    const last = messages.at(-1);
    if (
      last?.role !== "assistant" ||
      last.stopReason !== "error" ||
      !isContextOverflow(last)
    )
      return undefined;
    const shrinkable = messages
      .slice(0, -1)
      .some((message) => message.role === "assistant" || isHandoff(message));
    if (this.overflowed || !shrinkable) {
      const detail = last.errorMessage ?? "";
      throw new PiRunError(
        `${overflowMessage(compaction.contextWindow)}。服务商返回：${(this.options.redactError?.(detail) ?? detail).slice(0, 300)}`,
      );
    }
    this.overflowed = true;
    return "overflow";
  }

  /**
   * 换成“最初的消息 + 交接要点”，此前的回答、思考与工具结果都不再发送。
   * 不能只删改个别旧消息：新的 Claude 模型会校验思考之前的对话，改动后返回 400。
   */
  private async compact(reason: "threshold" | "overflow"): Promise<boolean> {
    this.compactPending = false;
    const { compactAt } = this.options.compaction!;
    const all = this.agent.state.messages;
    const messages = reason === "overflow" ? all.slice(0, -1) : all;
    const beforeTokens = estimateNextInput(messages, this.usageFrom);
    const summary =
      reason === "threshold" ? await this.summarize(messages) : undefined;
    if (this.replayController.signal.aborted) return false;
    const logical = (name: string) => this.logical(name);
    const method = summary ? "summary" : "fallback";
    const handoff = buildHandoff(
      method,
      collectWrites(messages, logical),
      summary ?? fallbackRecord(messages, compactAt * 0.25, logical),
    );
    this.agent.state.messages = [...initialMessages(messages), handoff];
    this.usageFrom = 0;
    const afterTokens = estimateNextInput(this.agent.state.messages);
    this.compactedTokens = afterTokens;
    // 已送达的轮数提醒随旧消息一起丢掉了，按剩余轮数补一条；还在队列里的会自己送达
    if (this.turnNoticed && !this.agent.hasQueuedMessages())
      this.agent.steer(turnNotice((this.options.maxTurns ?? 20) - this.turns));
    await this.options.onCheckpoint?.(this.agent.state.messages);
    await this.options.emit({
      type: "context_compacted",
      reason,
      method,
      beforeTokens,
      afterTokens,
      summary: handoffDetail(handoff),
    });
    return !this.replayController.signal.aborted;
  }

  /** 请模型写交接要点；请求与正常一轮相同，只在末尾多一条指令。失败时返回 undefined。 */
  private async summarize(
    messages: AgentMessage[],
  ): Promise<string | undefined> {
    const writer = new Agent({
      ...this.agentOptions,
      beforeToolCall: async () => ({
        block: true,
        reason: "整理要点时不执行工具",
      }),
      finishTurn: () => ({ action: "end" }),
    });
    writer.state.messages = messages;
    writer.subscribe(async (event) => {
      if (event.type === "message_end" && event.message.role === "assistant")
        await this.options.emit({ type: "usage", usage: event.message.usage });
    });
    const { signal } = this.replayController;
    const stop = () => writer.abort();
    signal.addEventListener("abort", stop, { once: true });
    try {
      await writer.prompt([
        { role: "user", content: SUMMARY_INSTRUCTION, timestamp: Date.now() },
      ]);
    } finally {
      signal.removeEventListener("abort", stop);
    }
    const reply = [...writer.state.messages]
      .reverse()
      .find((message) => message.role === "assistant");
    if (!reply || ["error", "aborted"].includes(reply.stopReason))
      return undefined;
    const text = reply.content
      .flatMap((block) => (block.type === "text" ? [block.text] : []))
      .join("\n")
      .trim();
    if (!text) return undefined;
    return reply.stopReason === "length"
      ? `${text}\n（要点达到输出上限，后面的内容缺失）`
      : text;
  }

  /** 只处理已开始回答后的断流；请求没能建立的失败已由请求级重试处理过。 */
  private async retryBrokenStream(): Promise<void> {
    if (this.options.maxRetries === 0) return;
    const { signal } = this.replayController;
    for (let attempt = 1; attempt <= STREAM_MAX_RETRIES; attempt++) {
      const messages = this.agent.state.messages;
      const last = messages.at(-1);
      if (
        signal.aborted ||
        !this.streamStarted ||
        last?.role !== "assistant" ||
        isContextOverflow(last) ||
        !isRetryableAssistantError(last)
      )
        return;
      const reason = last.errorMessage ?? "连接中断";
      await this.options.emit({
        type: "stream_retry",
        attempt,
        reason: this.options.redactError?.(reason) ?? reason,
        discardedText: this.turnText,
      });
      this.turnText = 0;
      const delay =
        (this.options.streamRetryDelayMs ?? 1000) * 2 ** (attempt - 1);
      const waited = await sleep(delay, true, { signal }).catch(() => false);
      if (!waited) return;
      this.agent.state.messages = messages.slice(0, -1);
      await this.agent.continue();
    }
  }
  async resume(messages: AgentMessage[]): Promise<void> {
    this.usageFrom = messages.length;
    const handoff = messages.findIndex(isHandoff);
    if (handoff >= 0)
      this.compactedTokens = estimateNextInput(messages.slice(0, handoff + 1));
    await resumeTools(
      this.agent,
      messages,
      this.options,
      this.replayController.signal,
      (name) => this.logical(name),
    );
    this.replayController.signal.throwIfAborted();
    this.compactPending = this.shouldCompact();
    await this.continue();
  }
  abort(): void {
    this.aborted = true;
    this.replayController.abort();
    this.agent.abort();
  }
  waitForIdle(): Promise<void> {
    return this.agent.waitForIdle();
  }

  /** 用于跨重启恢复的普通JSON消息快照，不写入事件日志。 */
  messages(): AgentMessage[] {
    return this.agent.state.messages.map((message) => ({
      ...message,
    })) as AgentMessage[];
  }

  private checkTerminal(): void {
    const last = [...this.agent.state.messages]
      .reverse()
      .find((message) => message.role === "assistant");
    if (this.aborted || last?.stopReason === "aborted")
      throw new PiRunError("运行已取消", true);
    if (last?.stopReason === "error" || this.agent.state.errorMessage) {
      const message =
        last?.errorMessage || this.agent.state.errorMessage || "模型请求失败";
      throw new PiRunError(this.options.redactError?.(message) ?? message);
    }
    if (!last || (!last.content.length && !last.usage.totalTokens))
      throw new PiRunError("模型返回空响应且用量为零");
  }

  private logical(name: string): string {
    return this.logicalNames.get(name) ?? name;
  }
  private async forward(
    event: AgentEvent,
    emit: PiAgentHostOptions["emit"],
  ): Promise<void> {
    // Pi 只有在服务商接受请求后才发出非错误的开始事件
    if (event.type === "message_start" && event.message.role === "assistant") {
      this.streamStarted = event.message.stopReason !== "error";
      this.turnText = 0;
    }
    if (event.type === "message_update") {
      const update = event.assistantMessageEvent;
      if (update.type === "text_delta") {
        this.turnText += update.delta.length;
        await emit({ type: "text_delta", delta: update.delta });
      }
      if (update.type === "thinking_delta")
        await emit({ type: "reasoning_delta", delta: update.delta });
    }
    if (event.type === "tool_execution_start")
      await emit({
        type: "tool_started",
        toolName: this.logical(event.toolName),
        toolCallId: event.toolCallId,
        args: event.args,
      });
    if (event.type === "tool_execution_end")
      await emit({
        type: "tool_finished",
        toolName: this.logical(event.toolName),
        toolCallId: event.toolCallId,
        ok: !event.isError,
      });
    if (event.type === "message_end" && event.message.role === "assistant")
      await emit({ type: "usage", usage: event.message.usage });
  }
}
