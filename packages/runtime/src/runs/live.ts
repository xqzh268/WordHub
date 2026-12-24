import { createId } from "@wordhub/store";
import { attachmentEventPayload } from "../attachments.js";
import { PermissionGuard } from "../tools/permissions.js";
import { PiRunError } from "../host/pi-agent-host.js";
import type { ModelRef } from "../types.js";
import type { AgentMessage } from "@earendil-works/pi-agent-core";
import type { Api, Model } from "@earendil-works/pi-ai";
import { DEFAULT_CONTEXT_MAX_TOKENS } from "../context/builder.js";
import { contextLimits, type ModelWindow } from "../context/window.js";
import { createRunHost } from "./host.js";
import type {
  RunRequest,
  HostState,
  RunHostDeps,
  RunLoopDeps,
} from "./run-types.js";
import { echoTool } from "./echo-tool.js";
import { hasPendingEscalation } from "./escalation.js";
import {
  budgetedStream,
  budgetForRun,
  configureRunBudget,
} from "../budget/hard-limit.js";

/** 窗口未知（为 0）时沿用固定预算。 */
const modelWindow = (model: Model<Api>): ModelWindow | undefined =>
  model.contextWindow > 0
    ? { contextWindow: model.contextWindow, maxOutputTokens: model.maxTokens }
    : undefined;
const initialTokens = (model: Model<Api>): number => {
  const window = modelWindow(model);
  return window
    ? contextLimits(window).initialTokens
    : DEFAULT_CONTEXT_MAX_TOKENS;
};

export function createRunLoop(deps: RunLoopDeps) {
  async function runLive(request: RunRequest): Promise<void> {
    const store = await deps.ensureRunContext(request);
    const runtime = await deps.resolveAgent(request);
    const runtimeModels =
      request.mode === "mock" ? deps.mockModels : deps.models;
    const model = runtimeModels.getModel(
      runtime.modelRef.provider,
      runtime.modelRef.id,
    );
    if (!model)
      throw new Error(
        "model not found: " +
          runtime.modelRef.provider +
          "/" +
          runtime.modelRef.id,
      );
    if (
      request.mode !== "mock" &&
      !(await runtimeModels.getAuth(runtime.modelRef.provider))
    )
      throw new Error(
        `${runtime.modelRef.provider}的API密钥未配置，请在设置页添加`,
      );
    const agentId = runtime.definition?.name ?? request.agentId ?? "writer";
    const snapshot = request.resume
      ? store.latestRunSnapshot(request.runId)
      : undefined;
    if (request.resume && !snapshot)
      throw new Error("运行快照不存在，请重新发起");
    if (!request.resume)
      store.startRun({
        projectId: request.projectId!,
        sessionId: request.sessionId!,
        runId: request.runId,
        prompt: request.prompt,
        model: model.id,
      });
    const taskId = request.taskId ?? `task_${request.runId}`;
    const context = deps.runContexts.get(request.runId);
    if (context) context.taskId = taskId;
    if (!request.resume && !store.getTask(taskId))
      store.createTask({
        id: taskId,
        projectId: request.projectId!,
        sessionId: request.sessionId!,
        runId: request.workflowId ?? request.runId,
        kind: request.taskKind ?? "agent.run",
        status: "running",
        assignedAgent: agentId,
        dependencies: [],
        contextSnapshotId: `snap_${request.runId}`,
        attempt: 1,
        maxAttempts: 1,
      });
    if (!request.resume && !request.internal)
      deps.appendRunEvent(
        store,
        request,
        "task.created",
        { type: "system", id: "coordinator" },
        { taskId, kind: "agent.run", assignedAgent: agentId },
      );
    if (!request.resume)
      deps.appendRunEvent(
        store,
        request,
        "task.started",
        { type: "system", id: "coordinator" },
        { taskId, assignedAgent: agentId, workflowId: request.workflowId },
      );
    if (!request.resume && !request.internal)
      deps.appendRunEvent(
        store,
        request,
        "chat.user_message",
        { type: "user", id: "user" },
        {
          text: request.rawPrompt ?? request.prompt,
          ...attachmentEventPayload(request.attachments),
          mentions: request.mentions ?? [],
          workflowId: request.workflowId,
          taskId,
          nodeId: request.nodeId,
        },
        "prompt:" + request.runId,
      );
    if (!request.resume)
      deps.appendRunEvent(
        store,
        request,
        "run.started",
        {
          type: "agent",
          id: agentId,
          agentVersion: runtime.definition?.version,
        },
        {
          agentId,
          agentVersion: runtime.definition?.version,
          model: model.id,
          reasoning: runtime.modelRef.reasoning,
          mode: request.mode ?? "live",
          mentions: request.mentions ?? [],
          workflowId: request.workflowId,
          taskId,
          nodeId: request.nodeId,
        },
      );
    if (request.resume) store.resumeRun(request.runId);
    store.updateTask(taskId, { status: "running" });
    const guard = new PermissionGuard();
    const configuredTools = runtime.definition
      ? await deps.createAgentTools(request, store, runtime.definition)
      : [];
    const systemPrompt = request.toolRoundTrip
      ? "你是文枢工具调用验证助手。必须先调用wordhub_echo两次，每次传入不同中文短句；收到两次工具结果后，只用一句中文总结。"
      : (snapshot?.systemPrompt ??
        `${runtime.definition?.systemPrompt || "你是文枢P1后台写作助手。"}\n请按用户要求实际调用工具完成读写，再回答。`);
    const state: HostState = {
      text: "",
      lastUsage: undefined,
      hasSideEffects: false,
      hasCommittedWrite: false,
      activeModelForSnapshot: { provider: model.provider, id: model.id },
      activeRefForSnapshot: runtime.modelRef,
    };
    let snapshotSequence = snapshot?.sequence ?? 0;
    const saveSnapshot = (
      messages: unknown[],
      pendingToolCalls?: unknown[],
    ) => {
      store.saveRunSnapshot({
        id: createId("snap"),
        projectId: request.projectId!,
        sessionId: request.sessionId!,
        runId: request.runId,
        sequence: ++snapshotSequence,
        messages,
        systemPrompt,
        model: {
          provider: state.activeModelForSnapshot.provider,
          id: state.activeModelForSnapshot.id,
          reasoning: state.activeRefForSnapshot.reasoning,
        },
        pendingToolCalls,
      });
    };
    let usedModel = model;
    let usedRef = runtime.modelRef;
    const hostDeps: RunHostDeps = {
      runtimeModels,
      request,
      definition: runtime.definition,
      agentId,
      store,
      guard,
      configuredTools,
      systemPrompt,
      echoTool,
      pendingApprovals: deps.pendingApprovals,
      restoredApprovals: deps.restoredApprovals,
      redactError: deps.redactError,
      runContexts: deps.runContexts,
      appendRunEvent: deps.appendRunEvent,
      post: deps.post,
      saveSnapshot,
    };
    const createHost = (activeModel: typeof model, activeRef: ModelRef) =>
      createRunHost(hostDeps, state, activeModel, activeRef);
    try {
      await configureRunBudget(store, request);
      const budget = budgetForRun(store, request);
      if (budget) {
        const config = await deps.loadModelConfig(request.projectPath);
        hostDeps.streamFn = budgetedStream(
          runtimeModels,
          config,
          budget,
          request.mode,
        );
      }
      if (deps.runContexts.get(request.runId)?.cancelled) return;
      if (!request.resume) {
        // 取消时上下文会从表里移除，先取出来供等待后判断。
        const own = deps.runContexts.get(request.runId);
        const waiting = new AbortController();
        deps.active.set(request.runId, waiting);
        await deps.waitForSummary(request, waiting.signal);
        if (waiting.signal.aborted || own?.cancelled) return;
      }
      let host = createHost(model, runtime.modelRef);
      deps.active.set(request.runId, host);
      if (request.resume)
        deps.post({
          type: "run.started",
          runId: request.runId,
          model: model.id,
          reasoning: runtime.modelRef.reasoning,
          resumed: true,
        });
      const buildPrompt = async (target: typeof model) =>
        (
          await deps.buildRunContext(request, store, runtime.definition, {
            supportsImages: target.input.includes("image"),
            window: modelWindow(target),
          })
        ).messages;
      const promptMessages = snapshot
        ? (snapshot.messages as AgentMessage[])
        : await buildPrompt(model);
      if (!snapshot) saveSnapshot(promptMessages);
      try {
        if (snapshot) await host.resume(promptMessages);
        else await host.prompt(promptMessages);
      } catch (error) {
        // 用户已取消（上下文随之移除），不能再让备用模型接着跑
        const current = deps.runContexts.get(request.runId);
        if (!current || current.cancelled) throw error;
        const fallbackRef = runtime.fallbackRef;
        const fallbackModel = fallbackRef
          ? runtimeModels.getModel(fallbackRef.provider, fallbackRef.id)
          : undefined;
        if (
          !fallbackRef ||
          !fallbackModel ||
          (fallbackRef.provider === runtime.modelRef.provider &&
            fallbackRef.id === runtime.modelRef.id) ||
          request.resume ||
          state.hasSideEffects ||
          // 备用服务商没配密钥时必然失败，保留主模型的错误才有排查价值
          !(await runtimeModels
            .getAuth(fallbackRef.provider)
            .catch(() => undefined))
        )
          throw error;
        deps.appendRunEvent(
          store,
          request,
          "run.fallback",
          { type: "system", id: "worker" },
          {
            from: `${runtime.modelRef.provider}/${runtime.modelRef.id}`,
            to: `${fallbackRef.provider}/${fallbackRef.id}`,
            reason: error instanceof Error ? error.message : String(error),
          },
        );
        state.text = "";
        state.lastUsage = undefined;
        usedModel = fallbackModel;
        usedRef = fallbackRef;
        host = createHost(fallbackModel, fallbackRef);
        deps.active.set(request.runId, host);
        // 备用模型窗口更小时，按它的窗口重新分配资料
        const smaller = initialTokens(fallbackModel) < initialTokens(model);
        await host.prompt(
          smaller ? await buildPrompt(fallbackModel) : promptMessages,
        );
      }
      const context = deps.runContexts.get(request.runId);
      if (!context || context.cancelled) return;
      const workflowIds = new Set(
        [request.runId, request.workflowId].filter((id): id is string =>
          Boolean(id),
        ),
      );
      const escalated = hasPendingEscalation(
        store.listEvents(request.projectId!, request.sessionId),
        workflowIds,
      );
      if (escalated) {
        store.updateTask(taskId, { status: "waiting_approval" });
        store.finishRun(request.runId, "waiting_approval");
        deps.appendRunEvent(
          store,
          request,
          "run.waiting_approval",
          { type: "system", id: "coordinator" },
          { reason: "质询等待用户裁决" },
        );
        context.finished = true;
        return;
      }
      store.updateTask(taskId, { status: "succeeded" });
      deps.appendRunEvent(
        store,
        request,
        "task.succeeded",
        { type: "system", id: "coordinator" },
        { taskId },
      );
      store.finishRun(request.runId, "succeeded");
      deps.appendRunEvent(
        store,
        request,
        "run.finished",
        {
          type: "agent",
          id: agentId,
          agentVersion: runtime.definition?.version,
        },
        {
          ok: true,
          model: usedModel.id,
          reasoning: usedRef.reasoning,
          text: state.text,
          usage: state.lastUsage,
        },
      );
      context.finished = true;
    } catch (error) {
      const context = deps.runContexts.get(request.runId);
      if (!context || context.cancelled) return;
      const message =
        error instanceof PiRunError
          ? error.message
          : error instanceof Error
            ? error.message
            : String(error);
      if (
        state.hasCommittedWrite &&
        error instanceof PiRunError &&
        message.includes("最大工具轮数")
      ) {
        store.updateTask(taskId, { status: "succeeded" });
        deps.appendRunEvent(
          store,
          request,
          "task.succeeded",
          { type: "system", id: "coordinator" },
          { taskId, recoveredAfterWrite: true },
        );
        store.finishRun(request.runId, "succeeded");
        deps.appendRunEvent(
          store,
          request,
          "run.finished",
          {
            type: "agent",
            id: agentId,
            agentVersion: runtime.definition?.version,
          },
          {
            ok: true,
            model: usedModel.id,
            reasoning: usedRef.reasoning,
            text: state.text,
            usage: state.lastUsage,
            recoveredAfterWrite: true,
          },
        );
        if (context) context.finished = true;
        return;
      }
      store.finishRun(
        request.runId,
        error instanceof PiRunError && error.aborted ? "cancelled" : "failed",
        message,
      );
      store.updateTask(taskId, {
        status:
          error instanceof PiRunError && error.aborted ? "cancelled" : "failed",
        checkpoint: { error: message },
      });
      deps.appendRunEvent(
        store,
        request,
        error instanceof PiRunError && error.aborted
          ? "task.cancelled"
          : "task.failed",
        { type: "system", id: "coordinator" },
        { taskId, error: message },
      );
      deps.appendRunEvent(
        store,
        request,
        error instanceof PiRunError && error.aborted
          ? "run.aborted"
          : "run.error",
        { type: "system", id: "worker" },
        { error: message },
      );
      if (context) context.finished = true;
      throw error;
    } finally {
      deps.active.delete(request.runId);
      deps.pendingApprovals.delete(request.runId);
      deps.runContexts.delete(request.runId);
    }
  }
  return { runLive };
}
