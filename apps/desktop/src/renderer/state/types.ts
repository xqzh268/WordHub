/** 群聊视图模型：由 Agent 运行事件投影而来；事件日志才是事实来源（见 docs/p0-contracts.md）。 */
import type {
  ApprovalEdit,
  ChatAttachment as ContractChatAttachment,
} from "@wordhub/contracts";
import type { ContextEntry } from "./contextManifest";

export type RenderableAttachment = ContractChatAttachment & {
  /** 仅当前界面持有的预览数据地址；历史恢复时按需从主进程读取。 */
  dataUrl?: string;
};

export type ToolStep = {
  id: string;
  name: string;
  label: string;
  status: "running" | "done" | "error";
  /** 这一步的对象：读写的路径或查询词。 */
  target?: string;
};

export type AgentStatus =
  | "thinking"
  | "streaming"
  | "done"
  | "aborted"
  | "interrupted"
  | "waiting_approval"
  | "error";

export type ChatItem =
  | {
      kind: "user";
      id: string;
      at: number;
      text: string;
      /** 这条消息发起的运行，记为项目决定时作为出处。 */
      runId?: string;
      attachments?: RenderableAttachment[];
    }
  | {
      kind: "agent";
      id: string;
      at: number;
      agentId: string;
      status: AgentStatus;
      text: string;
      tools: ToolStep[];
      runId?: string;
      error?: string;
      /** 仅在本次运行中显示，不从事件日志恢复。 */
      reasoning?: string;
      reasoningOpen?: boolean;
      model?: string;
      reasoningLevel?: string;
      usage?: { input: number; output: number; total: number; cost?: number };
      context?: ContextEntry[];
      /** 编辑类改动的摘要，显示「查看差异 / 撤销」 */
      edit?: { label: string };
    }
  | {
      kind: "thread";
      id: string;
      at: number;
      from: string;
      to: string;
      round: number;
      maxRounds: number;
      severity: "blocking" | "minor";
      claim: string;
      category?: string;
      citations?: { source: string; quote: string }[];
      replies: { agentId: string; text: string }[];
    }
  | {
      kind: "approval";
      id: string;
      at: number;
      title: string;
      body: string;
      options: string[];
      runId?: string;
      resolved?: string;
      preview?: string;
      path?: string;
      contentLength?: number;
      diff?: { addedLines: number; removedLines: number };
      edits?: ApprovalEdit[];
      threadId?: string;
      workflowId?: string;
    }
  | {
      kind: "notice";
      id: string;
      at: number;
      text: string;
      tone?: "warn";
      /** 可展开查看的纯文本。 */
      detail?: string;
    }
  | {
      kind: "question";
      id: string;
      at: number;
      intakeId: string;
      questionId: string;
      key: string;
      level: 1 | 2;
      prompt: string;
      required: boolean;
      options: string[];
      value?: string;
      resolved?: boolean;
    }
  | {
      kind: "draft";
      id: string;
      at: number;
      intakeId: string;
      status: "generating" | "ready";
      source?: "model" | "template";
      error?: string;
      model?: string;
      documents: { file: string; title: string; content: string }[];
    }
  | {
      kind: "task";
      id: string;
      at: number;
      taskId: string;
      label: string;
      agentId?: string;
      taskKind?: string;
      status: "ready" | "running" | "succeeded" | "failed" | "blocked";
    };

export type Session = {
  id: string;
  title: string;
  items: ChatItem[];
  /** 缺省表示已就绪。每次加载使用独立对象，以便丢弃旧项目的迟到响应。 */
  history?: { status: "unloaded" | "loading" | "failed" };
};

export type PaperParagraph = {
  id: string;
  text: string;
  /** 最近一次修订的作者，用于显示作者色条 */
  author?: string;
  /** 评审提出的未决质询 */
  flag?: string;
};

export type View = "workspace" | "references" | "graph" | "settings";
export type PaperTab = "paper" | "outline" | "facts";
export type WorkerState =
  | "offline"
  | "starting"
  | "ready"
  | "busy"
  | "stopped"
  | "crashed";
