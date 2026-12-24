import {
  addRunUsage,
  chapterLengthId,
  chapterLengthNotice,
  type ApprovalEdit,
  type ChatAttachment,
  contextCompactedNotice,
  type Event,
  latexCheckedNotice,
  ledgerCheckedNotice,
  sanitizeApprovalEdits,
  sanitizeChatAttachments,
  toolTarget,
} from "@wordhub/contracts";

export type ProjectedTool = {
  id: string;
  name: string;
  status: "running" | "done" | "error";
  /** 读写的路径或查询词。 */
  target?: string;
};
export type ProjectedContext = {
  id: string;
  kind: string;
  sourcePath?: string;
  estimatedTokens: number;
  tokenBudget?: number;
  truncated?: boolean;
  includedTurns?: number;
  omittedTurns?: number;
  excerptedTurns?: number;
  coveredTurns?: number;
  entries?: number;
  omittedEntries?: number;
};
export type ProjectedChatItem =
  | {
      kind: "user";
      id: string;
      at: number;
      text: string;
      attachments?: ChatAttachment[];
      eventId: string;
    }
  | {
      kind: "agent";
      id: string;
      at: number;
      agentId: string;
      status:
        | "thinking"
        | "streaming"
        | "done"
        | "aborted"
        | "interrupted"
        | "waiting_approval"
        | "error";
      text: string;
      tools: ProjectedTool[];
      runId: string;
      model?: string;
      reasoning?: string;
      usage?: { input: number; output: number; total: number; cost?: number };
      context?: ProjectedContext[];
      error?: string;
      eventId: string;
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
      eventId: string;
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
      /** timeline / character / fact / commonsense / style */
      category?: string;
      citations?: { source: string; quote: string }[];
      replies: { agentId: string; text: string }[];
      eventId: string;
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
      eventId: string;
    }
  | {
      kind: "notice";
      id: string;
      at: number;
      text: string;
      tone?: "warn";
      /** 可展开查看的纯文本。 */
      detail?: string;
      eventId: string;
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
      eventId: string;
    }
  | {
      kind: "draft";
      id: string;
      at: number;
      intakeId: string;
      status: "generating" | "ready";
      /** model：模型生成；template：回退为问答模板 */
      source?: "model" | "template";
      /** 回退时记录模型失败的原因 */
      error?: string;
      model?: string;
      documents: { file: string; title: string; content: string }[];
      eventId: string;
    };

type RunProjection = Extract<ProjectedChatItem, { kind: "agent" }>;
export type ChatProjectionState = {
  items: ProjectedChatItem[];
  runs: Map<string, RunProjection>;
};
const timestamp = (value: string): number => {
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? parsed : 0;
};
const payloadOf = (event: Event): Record<string, unknown> =>
  event.payload && typeof event.payload === "object"
    ? (event.payload as Record<string, unknown>)
    : {};

export function createChatProjectionState(): ChatProjectionState {
  return { items: [], runs: new Map() };
}

/** 将一个事件折叠进在线投影；全量重放也只调用这一条路径。 */
export function applyChatEvent(
  state: ChatProjectionState,
  event: Event,
): ChatProjectionState {
  const payload = payloadOf(event);
  if (event.type === "chat.user_message" || event.type === "run.prompt") {
    const text =
      typeof payload.text === "string"
        ? payload.text
        : typeof payload.prompt === "string"
          ? payload.prompt
          : "";
    const attachments = sanitizeChatAttachments(payload.attachments);
    if (text || attachments.length)
      state.items.push({
        kind: "user",
        id: event.id,
        at: timestamp(event.occurredAt),
        text,
        ...(attachments.length ? { attachments } : {}),
        eventId: event.id,
      });
    return state;
  }
  if (event.type === "approval.requested") {
    const tool = typeof payload.tool === "string" ? payload.tool : "写入工具";
    state.items.push({
      kind: "approval",
      id: event.id,
      at: timestamp(event.occurredAt),
      title: "Agent请求写入",
      body: `${tool}需要你的确认后才能继续。`,
      preview:
        typeof payload.contentPreview === "string"
          ? payload.contentPreview
          : undefined,
      path: typeof payload.path === "string" ? payload.path : undefined,
      contentLength:
        typeof payload.contentLength === "number"
          ? payload.contentLength
          : undefined,
      diff:
        payload.diff && typeof payload.diff === "object"
          ? {
              addedLines: Number(
                (payload.diff as Record<string, unknown>).addedLines ?? 0,
              ),
              removedLines: Number(
                (payload.diff as Record<string, unknown>).removedLines ?? 0,
              ),
            }
          : undefined,
      edits: sanitizeApprovalEdits(payload.edits),
      options: ["批准", "拒绝"],
      runId: event.runId,
      eventId: event.id,
    });
    return state;
  }
  if (event.type === "permission.denied") {
    state.items.push({
      kind: "notice",
      id: event.id,
      at: timestamp(event.occurredAt),
      text:
        typeof payload.reason === "string"
          ? `权限被拒：${payload.reason}`
          : "权限被拒：该工具或路径不在Agent授权范围内。",
      tone: "warn",
      eventId: event.id,
    });
    return state;
  }
  if (event.type === "run.context_compacted") {
    state.items.push({
      kind: "notice",
      id: event.id,
      at: timestamp(event.occurredAt),
      ...contextCompactedNotice(payload),
      eventId: event.id,
    });
    return state;
  }
  if (event.type === "latex.checked" || event.type === "ledger.checked") {
    state.items.push({
      kind: "notice",
      id: event.id,
      at: timestamp(event.occurredAt),
      ...(event.type === "latex.checked"
        ? latexCheckedNotice(payload)
        : ledgerCheckedNotice(payload)),
      eventId: event.id,
    });
    return state;
  }
  if (event.type === "chapter.length_checked") {
    const id = chapterLengthId(event.runId, payload.path);
    const index = state.items.findIndex((item) => item.id === id);
    const item: ProjectedChatItem = {
      kind: "notice",
      id,
      at: state.items[index]?.at ?? timestamp(event.occurredAt),
      ...chapterLengthNotice(payload),
      eventId: event.id,
    };
    if (index < 0) state.items.push(item);
    else state.items[index] = item;
    return state;
  }
  if (event.type === "editor.check") {
    const metrics =
      payload.metrics && typeof payload.metrics === "object"
        ? (payload.metrics as Record<string, unknown>)
        : {};
    const violations = Array.isArray(payload.violations)
      ? payload.violations.flatMap((item) => {
          if (!item || typeof item !== "object") return [];
          const message = (item as Record<string, unknown>).message;
          return typeof message === "string" ? [message] : [];
        })
      : [];
    const ok = payload.ok === true;
    state.items.push({
      kind: "notice",
      id: event.id,
      at: timestamp(event.occurredAt),
      text: ok
        ? `编辑检查通过：${Number(metrics.wordCount ?? 0)}字，对话占比${(Number(metrics.dialogueRatio ?? 0) * 100).toFixed(1)}%。`
        : `编辑检查发现${violations.length}项：${violations.join("；")}`,
      ...(ok ? {} : { tone: "warn" as const }),
      eventId: event.id,
    });
    return state;
  }
  if (
    event.type === "intake.draft.started" ||
    event.type === "intake.draft.ready" ||
    event.type === "intake.draft.failed"
  ) {
    const intakeId =
      typeof payload.intakeId === "string" ? payload.intakeId : undefined;
    if (!intakeId) return state;
    const id = `draft_${intakeId}`;
    let item = state.items.find(
      (candidate): candidate is Extract<ProjectedChatItem, { kind: "draft" }> =>
        candidate.kind === "draft" && candidate.id === id,
    );
    if (!item) {
      item = {
        kind: "draft",
        id,
        at: timestamp(event.occurredAt),
        intakeId,
        status: "generating",
        documents: [],
        eventId: event.id,
      };
      state.items.push(item);
    }
    item.eventId = event.id;
    if (event.type === "intake.draft.started") {
      item.status = "generating";
      item.documents = [];
      item.error = undefined;
    } else if (event.type === "intake.draft.failed") {
      item.error =
        typeof payload.error === "string" ? payload.error : "未知错误";
    } else {
      item.status = "ready";
      item.source = payload.source === "model" ? "model" : "template";
      item.model =
        typeof payload.model === "string" ? payload.model : undefined;
      if (typeof payload.error === "string") item.error = payload.error;
      const documents =
        payload.documents && typeof payload.documents === "object"
          ? (payload.documents as Record<string, unknown>)
          : {};
      const isAcademicDraft = Object.hasOwn(documents, "terminology.md");
      const titles: Record<string, string> = isAcademicDraft
        ? {
            "outline.md": "大纲",
            "setting.md": "研究设定",
            "terminology.md": "术语与符号表",
            "style.md": "写作规范",
          }
        : {
            "outline.md": "大纲",
            "characters.md": "人物档案",
            "setting.md": "设定词典",
            "style.md": "文风基准",
          };
      item.documents = Object.entries(documents).flatMap(([file, content]) =>
        typeof content === "string"
          ? [{ file, title: titles[file] ?? file, content }]
          : [],
      );
    }
    return state;
  }
  if (event.type === "intake.question") {
    const intakeId =
      typeof payload.intakeId === "string" ? payload.intakeId : undefined;
    const questionId =
      typeof payload.questionId === "string" ? payload.questionId : undefined;
    const key = typeof payload.key === "string" ? payload.key : undefined;
    if (!intakeId || !questionId || !key) return state;
    const existing = state.items.find(
      (item): item is Extract<ProjectedChatItem, { kind: "question" }> =>
        item.kind === "question" && item.questionId === questionId,
    );
    const next = {
      kind: "question" as const,
      id: questionId,
      at: timestamp(event.occurredAt),
      intakeId,
      questionId,
      key,
      level: (Number(payload.level ?? 2) === 1 ? 1 : 2) as 1 | 2,
      prompt:
        typeof payload.prompt === "string"
          ? payload.prompt
          : "请补充纲领信息。",
      required: payload.required !== false,
      options: Array.isArray(payload.options)
        ? payload.options.map(String)
        : [],
      value: undefined,
      resolved: false,
      eventId: event.id,
    };
    if (existing) Object.assign(existing, next);
    else state.items.push(next);
    return state;
  }
  if (event.type === "intake.answer") {
    const questionId =
      typeof payload.questionId === "string" ? payload.questionId : undefined;
    if (!questionId) return state;
    const question = state.items.find(
      (item): item is Extract<ProjectedChatItem, { kind: "question" }> =>
        item.kind === "question" && item.questionId === questionId,
    );
    if (question) {
      question.value = typeof payload.value === "string" ? payload.value : "";
      question.resolved = true;
      question.eventId = event.id;
    }
    return state;
  }
  if (event.type === "intake.reset") {
    const intakeId =
      typeof payload.intakeId === "string" ? payload.intakeId : undefined;
    const fromKey =
      typeof payload.fromKey === "string" ? payload.fromKey : undefined;
    const explicitResetKeys = Array.isArray(payload.resetKeys)
      ? payload.resetKeys.filter(
          (item): item is string => typeof item === "string",
        )
      : undefined;
    if (!intakeId || (!fromKey && !explicitResetKeys?.length)) return state;
    const order = [
      "premise",
      "protagonist",
      "conflict",
      "world",
      "viewpointTone",
      "theme",
      "audience",
      "chapterCount",
      "mustInclude",
      "forbidden",
      "confirm",
    ];
    const fromIndex = fromKey ? order.indexOf(fromKey) : -1;
    const reset = new Set(
      explicitResetKeys?.length
        ? explicitResetKeys
        : fromIndex >= 0
          ? order.slice(fromIndex)
          : fromKey
            ? [fromKey]
            : [],
    );
    for (const item of state.items)
      if (
        item.kind === "question" &&
        item.intakeId === intakeId &&
        reset.has(item.key)
      ) {
        item.value = undefined;
        item.resolved = false;
        item.eventId = event.id;
      }
    return state;
  }
  if (event.type === "intake.confirmed") {
    const intakeId =
      typeof payload.intakeId === "string" ? payload.intakeId : undefined;
    if (!intakeId) return state;
    for (const item of state.items)
      if (item.kind === "question" && item.intakeId === intakeId) {
        item.resolved = true;
        item.eventId = event.id;
      }
    return state;
  }
  if (event.type === "challenge.raise") {
    const threadId =
      typeof payload.threadId === "string" ? payload.threadId : event.id;
    state.items.push({
      kind: "thread",
      id: threadId,
      at: timestamp(event.occurredAt),
      from: event.actor.id,
      to: typeof payload.target === "string" ? payload.target : "planner",
      round: Number(payload.round ?? 1),
      maxRounds: 2,
      severity: payload.severity === "minor" ? "minor" : "blocking",
      claim: typeof payload.claim === "string" ? payload.claim : "",
      ...(typeof payload.category === "string"
        ? { category: payload.category }
        : {}),
      ...(Array.isArray(payload.citations)
        ? {
            citations: payload.citations.flatMap((entry) =>
              entry &&
              typeof entry === "object" &&
              typeof (entry as Record<string, unknown>).source === "string" &&
              typeof (entry as Record<string, unknown>).quote === "string"
                ? [
                    {
                      source: (entry as { source: string }).source,
                      quote: (entry as { quote: string }).quote,
                    },
                  ]
                : [],
            ),
          }
        : {}),
      replies: [],
      eventId: event.id,
    });
    return state;
  }
  if (event.type === "challenge.reply") {
    const threadId =
      typeof payload.threadId === "string" ? payload.threadId : undefined;
    const thread = threadId
      ? [...state.items]
          .reverse()
          .find(
            (item): item is Extract<ProjectedChatItem, { kind: "thread" }> =>
              item.kind === "thread" && item.id === threadId,
          )
      : undefined;
    if (thread) {
      thread.round = Number(payload.round ?? thread.round);
      thread.replies.push({
        agentId: event.actor.id,
        text: typeof payload.text === "string" ? payload.text : "",
      });
      thread.eventId = event.id;
    }
    return state;
  }
  if (event.type === "escalation.created") {
    state.items.push({
      kind: "approval",
      id: event.id,
      at: timestamp(event.occurredAt),
      title: "质询需要你的裁决",
      body:
        typeof payload.reason === "string"
          ? payload.reason
          : "两个Agent仍未达成一致，请选择后继续工作流。",
      options: ["接受修改", "保留原文"],
      runId: event.runId,
      threadId:
        typeof payload.threadId === "string" ? payload.threadId : undefined,
      workflowId:
        typeof payload.workflowId === "string"
          ? payload.workflowId
          : event.runId,
      eventId: event.id,
    });
    return state;
  }
  if (event.type.startsWith("task.")) {
    const taskId =
      typeof payload.taskId === "string" ? payload.taskId : undefined;
    if (!taskId) return state;
    const status =
      event.type === "task.succeeded"
        ? "succeeded"
        : event.type === "task.failed"
          ? "failed"
          : event.type === "task.blocked"
            ? "blocked"
            : event.type === "task.started"
              ? "running"
              : "ready";
    const existing = state.items.find(
      (item): item is Extract<ProjectedChatItem, { kind: "task" }> =>
        item.kind === "task" && item.taskId === taskId,
    );
    if (existing) {
      existing.status = status;
      existing.eventId = event.id;
    } else {
      state.items.push({
        kind: "task",
        id: `task_${taskId}`,
        at: timestamp(event.occurredAt),
        taskId,
        label: typeof payload.kind === "string" ? payload.kind : "Agent任务",
        agentId:
          typeof payload.assignedAgent === "string"
            ? payload.assignedAgent
            : undefined,
        taskKind: typeof payload.kind === "string" ? payload.kind : undefined,
        status,
        eventId: event.id,
      });
    }
    return state;
  }
  if (
    event.type === "approval.granted" ||
    event.type === "approval.rejected" ||
    event.type === "approval.expired"
  ) {
    const approval = [...state.items]
      .reverse()
      .find(
        (item): item is Extract<ProjectedChatItem, { kind: "approval" }> =>
          item.kind === "approval" && item.runId === event.runId,
      );
    if (approval)
      approval.resolved =
        event.type === "approval.granted"
          ? "批准"
          : event.type === "approval.rejected"
            ? "拒绝"
            : "已过期，可重新发起";
    return state;
  }
  if (event.type === "escalation.resolved") {
    const approval = [...state.items].reverse().find(
      (item): item is Extract<ProjectedChatItem, { kind: "approval" }> =>
        item.kind === "approval" &&
        // 裁决请求可能由子任务发出，裁决结果总是记在工作流名下
        (item.runId === event.runId || item.workflowId === event.runId) &&
        item.threadId === payload.threadId,
    );
    if (approval)
      approval.resolved =
        payload.decision === "accept" ? "接受修改" : "保留原文";
    return state;
  }
  if (!event.runId) return state;
  const projectsRun = new Set([
    "run.text_delta",
    "run.stream_retry",
    "run.tool_started",
    "run.tool_finished",
    "run.finished",
    "run.started",
    "run.usage",
    "context.injected",
    "run.aborted",
    "run.interrupted",
    "run.waiting_approval",
    "run.error",
  ]);
  if (!projectsRun.has(event.type)) return state;
  let run = state.runs.get(event.runId);
  if (!run) {
    run = {
      kind: "agent",
      id: `agent_${event.runId}`,
      at: timestamp(event.occurredAt),
      agentId:
        typeof payload.agentId === "string" ? payload.agentId : event.actor.id,
      status: "thinking",
      text: "",
      tools: [],
      runId: event.runId,
      eventId: event.id,
    };
    state.runs.set(event.runId, run);
    state.items.push(run);
  }
  run.eventId = event.id;
  if (event.type === "run.text_delta") {
    run.status = "streaming";
    if (typeof payload.delta === "string") run.text += payload.delta;
  } else if (event.type === "run.stream_retry") {
    // 断流后重发这一轮，撤回已显示的半截文字
    const discarded = Number(payload.discardedText);
    if (Number.isSafeInteger(discarded) && discarded > 0)
      run.text = run.text.slice(0, -discarded);
  } else if (event.type === "run.tool_started") {
    const target = toolTarget(payload.args);
    const step: ProjectedTool = {
      id:
        typeof payload.toolCallId === "string" ? payload.toolCallId : event.id,
      name: typeof payload.tool === "string" ? payload.tool : "tool",
      status: "running",
      ...(target ? { target } : {}),
    };
    // 审批恢复后会以同一编号重新开始，不重复列出。
    const index = run.tools.findIndex((tool) => tool.id === step.id);
    if (index < 0) run.tools.push(step);
    else run.tools[index] = step;
  } else if (event.type === "run.tool_finished") {
    const toolId =
      typeof payload.toolCallId === "string" ? payload.toolCallId : undefined;
    const target = [...run.tools]
      .reverse()
      .find((tool) =>
        toolId ? tool.id === toolId : tool.status === "running",
      );
    if (target) target.status = payload.ok === false ? "error" : "done";
  } else if (event.type === "run.finished") {
    run.status = "done";
    if (typeof payload.text === "string" && !run.text) run.text = payload.text;
    if (typeof payload.model === "string") run.model = payload.model;
    if (typeof payload.reasoning === "string")
      run.reasoning = payload.reasoning;
  } else if (event.type === "run.started") {
    if (typeof payload.model === "string") run.model = payload.model;
    if (typeof payload.reasoning === "string")
      run.reasoning = payload.reasoning;
  } else if (event.type === "run.usage") {
    const usage =
      payload.usage && typeof payload.usage === "object"
        ? (payload.usage as Record<string, unknown>)
        : payload;
    run.usage = addRunUsage(run.usage, usage);
  } else if (event.type === "context.injected") {
    const manifest = Array.isArray(payload.manifest) ? payload.manifest : [];
    const nonNegativeInteger = (raw: unknown): number | undefined =>
      typeof raw === "number" && Number.isSafeInteger(raw) && raw >= 0
        ? raw
        : undefined;
    run.context = manifest.flatMap((item) => {
      if (!item || typeof item !== "object") return [];
      const value = item as Record<string, unknown>;
      if (typeof value.id !== "string" || typeof value.kind !== "string")
        return [];
      const projected: ProjectedContext = {
        id: value.id,
        kind: value.kind,
        sourcePath:
          typeof value.sourcePath === "string" ? value.sourcePath : undefined,
        estimatedTokens: Number(value.estimatedTokens ?? 0),
        tokenBudget:
          typeof value.tokenBudget === "number" ? value.tokenBudget : undefined,
      };
      if (typeof value.truncated === "boolean")
        projected.truncated = value.truncated;
      const includedTurns = nonNegativeInteger(value.includedTurns);
      if (includedTurns !== undefined) projected.includedTurns = includedTurns;
      const omittedTurns = nonNegativeInteger(value.omittedTurns);
      if (omittedTurns !== undefined) projected.omittedTurns = omittedTurns;
      const excerptedTurns = nonNegativeInteger(value.excerptedTurns);
      if (excerptedTurns !== undefined)
        projected.excerptedTurns = excerptedTurns;
      const coveredTurns = nonNegativeInteger(value.coveredTurns);
      if (coveredTurns !== undefined) projected.coveredTurns = coveredTurns;
      const entries = nonNegativeInteger(value.entries);
      if (entries !== undefined) projected.entries = entries;
      const omittedEntries = nonNegativeInteger(value.omittedEntries);
      if (omittedEntries !== undefined)
        projected.omittedEntries = omittedEntries;
      return [projected];
    });
  } else if (event.type === "run.aborted") run.status = "aborted";
  else if (event.type === "run.interrupted") run.status = "interrupted";
  else if (event.type === "run.waiting_approval")
    run.status = "waiting_approval";
  else if (event.type === "run.error") {
    run.status = "error";
    run.error = typeof payload.error === "string" ? payload.error : "运行失败";
  }
  return state;
}

/** 事件日志是唯一事实来源；在线事件与重启事件都经过同一个纯折叠函数。 */
export function projectChat(events: readonly Event[]): ProjectedChatItem[] {
  const state = createChatProjectionState();
  for (const event of [...events].sort((a, b) => a.seq - b.seq))
    applyChatEvent(state, event);
  return state.items;
}
