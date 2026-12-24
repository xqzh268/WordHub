import type {
  AgentEvent,
  AgentMessage,
  AgentTool,
} from "@earendil-works/pi-agent-core";
import type {
  Model,
  Models,
  ModelThinkingLevel,
  Usage,
} from "@earendil-works/pi-ai";

export type ReasoningLevel =
  | "off"
  | "minimal"
  | "low"
  | "medium"
  | "high"
  | "xhigh"
  | "max";
export type WriteLevel = "none" | "propose" | "write";
export type AgentSource = "builtin" | "project" | "global";

export type AgentFrontmatter = {
  name: string;
  displayName: string;
  description: string;
  avatar?: { glyph?: string; color?: string };
  model: ModelRef;
  fallback?: ModelRef;
  tools: string[];
  write: WriteLevel;
  writeScopes?: string[];
  confirmBeforeWrite?: boolean;
  memoryScopes: { read: string[]; write: string[] };
  canChallenge?: string[];
  maxTurns: number;
  skills?: string[];
};

export type AgentDefinition = AgentFrontmatter & {
  source: AgentSource;
  sourcePath: string;
  systemPrompt: string;
  version: string;
};

export type ModelRef = {
  provider: string;
  id: string;
  reasoning: ReasoningLevel;
};

/** 上下文长度的来源：用户填写 / 服务商接口 / Pi目录 / 探测请求 / 都没有时的默认值。 */
export type ContextWindowSource =
  | "user"
  | "remote"
  | "catalog"
  | "probe"
  | "default";

export type ModelCatalogEntry = {
  id: string;
  label: string;
  contextWindow: number;
  /** 旧配置没有这个字段，读取时推断。 */
  contextWindowSource?: ContextWindowSource;
  maxOutputTokens?: number;
  supportsReasoning: boolean;
  supportedReasoning?: ReasoningLevel[];
  /** 是否支持图片输入；undefined 表示来源未知，界面不据此拦截。 */
  supportsImages?: boolean;
  pricing: {
    inputUsdPerMillion: number;
    outputUsdPerMillion: number;
    cacheReadUsdPerMillion: number;
  };
  /** 价格来源：用户填写 / 与Pi目录中同名模型一致 / 未知（按0计，界面需明确提示）。内置目录模型省略。 */
  pricingSource?: "user" | "catalog" | "unknown";
};

export type CustomProviderApi =
  | "openai-completions"
  | "openai-responses"
  | "anthropic-messages";

export type ProviderConfig = {
  id: string;
  label: string;
  kind: "builtin" | "openai-compatible" | "custom";
  enabled: boolean;
  baseUrl?: string;
  /** 自定义Provider使用的Pi协议；builtin忽略。 */
  api?: CustomProviderApi;
  credentialRef?: string;
  /** 从其他工具导入时的来源；重新导入时据此更新同一服务商。 */
  origin?: { source: "cc-switch"; key: string };
  models: ModelCatalogEntry[];
  /** 预设Provider上额外追加或同步的模型清单。 */
  extraModels?: ModelCatalogEntry[];
  /** 预设Provider自带模型的上下文覆盖，键为模型ID；模型清单本身不存盘。 */
  contextOverrides?: Record<
    string,
    { value: number; source: ContextWindowSource }
  >;
  /** 选择器可见的模型ID白名单；省略表示全部可见。 */
  visibleModels?: string[];
  /** 置顶常用模型ID列表。 */
  pinnedModels?: string[];
};

export type ModelConfig = {
  schemaVersion: 1;
  defaults: ModelRef;
  providers: ProviderConfig[];
};

export type CredentialStore = {
  get(provider: string, reference?: string): Promise<string | undefined>;
  set(provider: string, secret: string, reference?: string): Promise<void>;
  delete(provider: string, reference?: string): Promise<void>;
};

export type ContextLayer = {
  id: string;
  kind: "bible" | "outline" | "recent" | "document" | "memory" | "custom";
  text: string;
  sourcePath?: string;
  /** 该层最多占用的估算token数；总预算仍受单次上下文上限约束。 */
  tokenBudget?: number;
  /** 内容因预算或来源上限被截短。 */
  truncated?: boolean;
  /** session-history层实际纳入的历史问答轮数。 */
  includedTurns?: number;
  /** session-history层因预算或轮数上限未纳入的问答轮数。 */
  omittedTurns?: number;
  /** session-history层中因过长而节选的轮数（只可能是最近一轮）。 */
  excerptedTurns?: number;
  /** session-summary层：摘要覆盖的轮数。 */
  coveredTurns?: number;
  /** session-summary与project-decisions层：带入的条数与因预算未带入的条数。 */
  entries?: number;
  omittedEntries?: number;
};

export type ContextManifestItem = ContextLayer & { estimatedTokens: number };
export type BuiltContext = {
  messages: AgentMessage[];
  manifest: ContextManifestItem[];
  estimatedTokens: number;
};

export type RuntimeStreamEvent =
  | { type: "text_delta"; delta: string }
  | { type: "reasoning_delta"; delta: string }
  | {
      type: "tool_started";
      toolName: string;
      toolCallId: string;
      args?: unknown;
    }
  | { type: "tool_finished"; toolName: string; toolCallId: string; ok: boolean }
  | { type: "usage"; usage: Usage }
  /** 回答中途断流、即将重发这一轮；discardedText 是这一轮已输出、需要撤回的正文长度。 */
  | {
      type: "stream_retry";
      attempt: number;
      reason: string;
      discardedText: number;
    }
  /** 前面的消息已换成交接要点；summary 是要点全文（含写入清单）。 */
  | {
      type: "context_compacted";
      reason: "threshold" | "overflow";
      method: "summary" | "fallback";
      beforeTokens: number;
      afterTokens: number;
      summary: string;
    }
  | { type: "agent_event"; event: AgentEvent };

export type PiRuntimeModel = Model<
  "deepseek" | "openai-completions" | "openai-responses" | string
>;
export type PiRuntimeModels = Models;
export type PiRuntimeTool = AgentTool;
export type PiRuntimeThinking = ModelThinkingLevel;
