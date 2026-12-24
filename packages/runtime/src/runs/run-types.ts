import type {
  Actor,
  ChatAttachment,
  Event,
  WorkflowId,
} from "@wordhub/contracts";
import type { WordHubStore } from "@wordhub/store";
import type {
  AgentMessage,
  AgentOptions,
  AgentTool,
} from "@earendil-works/pi-agent-core";
import type { Models } from "@earendil-works/pi-ai";
import type { ModelRef, AgentDefinition, ModelConfig } from "../types.js";
import type { ModelWindow } from "../context/window.js";
import type { PermissionGuard } from "../tools/permissions.js";

export type RunRequest = {
  type: "run";
  runId: string;
  prompt: string;
  rawPrompt?: string;
  agentId?: string;
  mentions?: string[];
  model?: string;
  reasoning?: string;
  mode?: "live" | "mock";
  maxCostUsd?: number;
  toolRoundTrip?: boolean;
  projectPath?: string;
  projectId?: string;
  sessionId?: string;
  resume?: boolean;
  workflow?: WorkflowId;
  workflowId?: string;
  taskId?: string;
  taskKind?: string;
  dependencies?: string[];
  internal?: boolean;
  nodeId?: string;
  attachments?: ChatAttachment[];
};

export type RunContext = {
  store: WordHubStore;
  request: RunRequest;
  cancelled: boolean;
  finished: boolean;
  waitingApproval?: boolean;
  taskId?: string;
};

export type PendingApproval = {
  toolCallId: string;
  toolName: string;
  args: unknown;
  resolve: (approved: boolean) => void;
};

export type AppendRunEvent = (
  store: WordHubStore,
  request: RunRequest,
  type: string,
  actor: Actor,
  payload: Record<string, unknown>,
  idempotencyKey?: string,
) => Event;

export type HostState = {
  text: string;
  lastUsage: unknown;
  hasSideEffects: boolean;
  hasCommittedWrite?: boolean;
  activeModelForSnapshot: { provider: string; id: string };
  activeRefForSnapshot: ModelRef;
};

export type RunHostDeps = {
  redactError: (text: string) => string;
  runtimeModels: Models;
  request: RunRequest;
  definition: AgentDefinition | undefined;
  agentId: string;
  store: WordHubStore;
  guard: PermissionGuard;
  configuredTools: AgentTool[];
  systemPrompt: string;
  streamFn?: AgentOptions["streamFn"];
  echoTool: AgentTool;
  pendingApprovals: Map<string, PendingApproval>;
  restoredApprovals: Map<string, boolean>;
  runContexts: Map<string, RunContext>;
  appendRunEvent: AppendRunEvent;
  post: (message: Record<string, unknown>) => void;
  saveSnapshot: (messages: unknown[], pendingToolCalls?: unknown[]) => void;
};

export type RunLoopDeps = {
  /** 抹掉错误文本里的密钥原文。 */
  redactError: (text: string) => string;
  post: (message: Record<string, unknown>) => void;
  models: Models;
  mockModels: Models;
  active: Map<string, { abort(): void }>;
  runContexts: Map<string, RunContext>;
  pendingApprovals: Map<string, PendingApproval>;
  restoredApprovals: Map<string, boolean>;
  ensureRunContext: (request: RunRequest) => Promise<WordHubStore>;
  resolveAgent: (request: RunRequest) => Promise<{
    definition: AgentDefinition;
    modelRef: ModelRef;
    fallbackRef?: ModelRef;
  }>;
  loadModelConfig: (projectPath?: string) => Promise<ModelConfig>;
  /** 会话摘要有缺口且正在整理时稍等片刻；signal 中止后立即返回。 */
  waitForSummary: (request: RunRequest, signal: AbortSignal) => Promise<void>;
  buildRunContext: (
    request: RunRequest,
    store: WordHubStore,
    definition: AgentDefinition,
    options?: { supportsImages?: boolean; window?: ModelWindow },
  ) => Promise<{ messages: AgentMessage[] }>;
  createAgentTools: (
    request: RunRequest,
    store: WordHubStore,
    definition: AgentDefinition,
  ) => Promise<AgentTool[]> | AgentTool[];
  appendRunEvent: AppendRunEvent;
};
