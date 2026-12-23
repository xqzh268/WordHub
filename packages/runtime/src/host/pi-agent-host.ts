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
  isRetryableAssistantError,
  type Model,
  type Models,
} from "@earendil-works/pi-ai";
import { MODEL_MAX_RETRIES, STREAM_MAX_RETRIES } from "../models/retry.js";
import type { ReasoningLevel, RuntimeStreamEvent } from "../types.js";
import { resumeTools } from "./resume-tools.js";

/** 剩这么多轮工具调用时提醒模型收尾。 */
const TURN_NOTICE = 5;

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
    let turns = 0;
    const stream =
      options.streamFn ?? options.models.streamSimple.bind(options.models);
    const maxRetries = options.maxRetries ?? MODEL_MAX_RETRIES;
    this.agent = new Agent({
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
      finishTurn: async (turn) => {
        await options.onCheckpoint?.(this.agent.state.messages);
        turns += 1;
        if (!turn.message.content.some((block) => block.type === "toolCall"))
          return;
        const maxTurns = options.maxTurns ?? 20;
        if (turns >= maxTurns)
          throw new PiRunError("已达到Agent的最大工具轮数，请缩小任务后重试");
        // 模型不知道有轮数上限，常把轮数全花在查资料上，到头来什么都没交付
        const notice = Math.min(TURN_NOTICE, Math.floor(maxTurns / 2));
        if (maxTurns - turns === notice)
          this.agent.steer({
            role: "user",
            content: `[系统提示] 本次任务还剩 ${notice} 轮工具调用，用完会被强制中止。请停止查阅，用已有资料完成交付：需要写入的现在就写（同一轮可以发起多个工具调用），最后一轮留给总结，说明没做完或待核实的部分。`,
            timestamp: Date.now(),
          });
      },
    });
    this.agent.subscribe((event) => this.forward(event, options.emit));
  }

  async prompt(prompt: string | AgentMessage[]): Promise<void> {
    if (typeof prompt === "string") await this.agent.prompt(prompt);
    else await this.agent.prompt(prompt);
    await this.retryBrokenStream();
    this.checkTerminal();
  }
  async continue(): Promise<void> {
    await this.agent.continue();
    await this.retryBrokenStream();
    this.checkTerminal();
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
    await resumeTools(
      this.agent,
      messages,
      this.options,
      this.replayController.signal,
      (name) => this.logical(name),
    );
    this.replayController.signal.throwIfAborted();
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
