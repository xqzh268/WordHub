/** 约定：作者对写法、范围、格式的要求；决定：作者作出或同意的选择；待办：还没了结的问题。 */
export type SummaryEntryKind = "constraint" | "decision" | "open";

/** active 带入上下文；其余只留作记录。dismissed 由作者作废，重建后仍然有效。 */
export type SummaryEntryStatus = "active" | "replaced" | "closed" | "dismissed";

export type SummaryEntry = {
  /** 会话内稳定的编号，如 K3。 */
  id: string;
  kind: SummaryEntryKind;
  text: string;
  /** 作者原话，已核对能在出处轮次里逐字找到。 */
  quote: string;
  /** 出处轮次的运行编号与从 1 开始的轮号。 */
  runId: string;
  turn: number;
  status: SummaryEntryStatus;
  /** 被哪一条替换。 */
  replacedBy?: string;
};

export type SessionSummaryPayload = {
  /** 摘要覆盖的轮数与截止事件序号；之后的轮次还没有整理。 */
  coveredTurns: number;
  throughSeq: number;
  /** 会话目前的总轮数，含工作流请求。 */
  totalTurns: number;
  entries: SummaryEntry[];
  progress: string;
  updatedAt: string;
  model?: string;
  /** 历次整理的累计费用；价格未知时省略。 */
  costUsd?: number;
};

export type SessionSummaryState = {
  /** 项目设置是否开启自动整理。 */
  enabled: boolean;
  updating: boolean;
  /** 最近一次整理失败的原因；成功后清除。 */
  error?: string;
  /** 还没有整理过时省略。 */
  summary?: SessionSummaryPayload;
};

/** 某一轮的原文，用于核对条目出处。 */
export type SessionTurnSource = {
  runId: string;
  turn: number;
  user: string;
  /** 普通问答的答复；工作流请求没有。 */
  assistant?: string;
  /** 工作流请求的结果说明。 */
  outcome?: string;
};

/** 整理状态变化时推送的 run.event；界面收到后重新读取 session.summary。 */
export type SessionSummaryMessage = {
  type: "session.summary";
  projectId: string;
  sessionId: string;
  status: "updating" | "ready" | "failed";
  reason?: string;
};
