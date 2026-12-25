import { createModels, InMemoryCredentialStore } from "@earendil-works/pi-ai";
import {
  fauxAssistantMessage,
  fauxProvider,
  fauxToolCall,
  type FauxResponseFactory,
} from "@earendil-works/pi-ai/providers/faux";
import path from "node:path";
import {
  ACADEMIC_PROJECT_TYPE,
  DEFAULT_MANUSCRIPT_DIR,
} from "@wordhub/academic";
import {
  NOVEL_PROJECT_TYPE,
  canonicalChapterName,
  canonicalChapterPath,
} from "@wordhub/novel";
import { WordHubStore, createId, timestamp } from "@wordhub/store";
import { ModelSettings } from "../models/settings.js";
import { detectContextWindow } from "../models/context-window.js";
import { probeEndpoint, queryProviderBalance } from "../models/endpoints.js";
import { redactKeys, redactSecrets } from "../models/redact.js";
import { fetchRemoteModels } from "../models/remote.js";
import {
  createRuntimeModels,
  defaultBaseUrlForPreset,
  presetEndpoint,
  envVarName,
  isUserDefined,
  registerCustomProviders,
} from "../models/providers.js";
import { ProjectService } from "../projects/service.js";
import { PiAgentHost } from "../host/pi-agent-host.js";
import { createRunLoop } from "./live.js";
import type { ExecutorOptions, RuntimeRequest } from "./executor-types.js";
import type { AppendRunEvent, RunRequest } from "./run-types.js";
export type { ExecutorOptions, RuntimeRequest } from "./executor-types.js";
import { createRequestHandler } from "./dispatcher.js";
import { createRunSupport } from "./support.js";
import {
  createSessionSummaries,
  SUMMARY_WAIT_MS,
} from "../context/summary/service.js";
import { createFactCollector } from "../facts/collect.js";
import { COLLECT_MARKER, mockCollectReply } from "../facts/extract.js";
import { createDecisionService } from "../decisions/service.js";
import { createChapterExpander } from "../coordinator/expand.js";
import { createWorkflowService } from "../coordinator/product.js";
import {
  createAcademicIntakeService,
  isAcademicIntakeId,
} from "../academic/intake.js";
import { createNovelIntakeService } from "../novel/intake.js";
import { createGraphService } from "../graph/service.js";
import { createLinkService } from "../graph/links.js";
import { createLatexService } from "../latex/service.js";

export function createRunExecutor(options: ExecutorOptions) {
  const post = options.post;
  // 密钥由主进程同步到这里；Pi按Provider先查已存凭据，再查各自的环境变量。
  const credentialStore = new InMemoryCredentialStore();
  const syncedProviders = new Set<string>();
  let syncedKeys: string[] = [];
  const syncCredentials = async (keys: Record<string, string>) => {
    syncedKeys = Object.values(keys);
    for (const [provider, key] of Object.entries(keys)) {
      syncedProviders.add(provider);
      await credentialStore.modify(provider, async () => ({
        type: "api_key",
        key,
      }));
    }
    for (const provider of [...syncedProviders])
      if (!(provider in keys)) {
        syncedProviders.delete(provider);
        await credentialStore.delete(provider);
      }
  };
  let credentialsReady: Promise<void> = Promise.resolve();
  const live = createRuntimeModels({ credentials: credentialStore });
  const models = options.models ?? live;
  /** 缺密钥时给出明确的Provider名；mock模式不需要。 */
  const assertAuth = async (provider: string): Promise<void> => {
    if (!(await models.getAuth(provider)))
      throw new Error(`${provider}的API密钥未配置，请在设置页添加`);
  };
  // 仅供Electron faux回归控制观察窗口；正常运行不设置该环境变量。
  const mockTokenRate = Number(process.env.WORDHUB_MOCK_TOKEN_RATE);
  const faux = fauxProvider({
    provider: "deepseek",
    models: [
      { id: "deepseek-v4-pro", reasoning: true },
      { id: "deepseek-flash", reasoning: true },
    ],
    ...(Number.isFinite(mockTokenRate) && mockTokenRate > 0
      ? { tokensPerSecond: mockTokenRate }
      : {}),
  });
  const simulated = createModels();
  simulated.setProvider(faux.provider);
  const mockModels = options.mockModels ?? simulated;
  const fauxStep: FauxResponseFactory = (context, _options, state) => {
    const names =
      (
        context.messages[0] as { toolsAdded?: Array<{ name: string }> }
      ).toolsAdded?.map((tool) => tool.name) ?? [];
    // 人物采访（模拟模式）：固定回答，便于端到端检查依据标注与越界提示
    const textOfMessage = (message: unknown): string => {
      const content = (message as { content?: unknown } | undefined)?.content;
      if (typeof content === "string") return content;
      if (Array.isArray(content))
        return content
          .map((block) =>
            block && typeof block === "object" && "text" in block
              ? String((block as { text: unknown }).text)
              : "",
          )
          .join("");
      return "";
    };
    if (textOfMessage(context.messages[0]).includes("【文枢·人物采访】")) {
      const asked = textOfMessage(context.messages.at(-1));
      // 回显他“已知的事”（只用于端到端检查认知边与别名是否进了提示词）
      if (asked.includes("列出已知")) {
        const system = textOfMessage(context.messages[0]);
        const lines = system
          .split("\n")
          .filter((line) => /^\[F\d+\]/u.test(line));
        const called =
          /你在故事里还有这些称呼：[^\n]*/u.exec(system)?.[0] ?? "";
        return fauxAssistantMessage(
          `（模拟采访）已知：\n${lines.join("\n")}\n${called}`,
          { stopReason: "stop" },
        );
      }
      return fauxAssistantMessage(
        asked.includes("越界")
          ? "（模拟采访）我和苏晚、阿福都有来往[F1]。"
          : "（模拟采访）这件事我记得很清楚[F1]。",
        { stopReason: "stop" },
      );
    }
    // 人物推演与推演报告（模拟模式）：固定输出，便于端到端检查流程
    if (textOfMessage(context.messages[0]).includes("【文枢·人物推演】")) {
      const asked = textOfMessage(context.messages.at(-1));
      const round = /第 (\d+)\//u.exec(asked)?.[1] ?? "?";
      return fauxAssistantMessage(
        `【行动】（模拟推演）第${round}轮，我按自己的打算行动。\n【心思】（模拟）我不信任对方。`,
        { stopReason: "stop" },
      );
    }
    if (textOfMessage(context.messages[0]).includes("【文枢·推演报告】"))
      return fauxAssistantMessage(
        "## 推演小结\n（模拟报告）局面逐步升级。\n\n## 可能的走向\n- 走向一（可能性：中等）\n\n## 对后续章节的建议\n- 保持克制",
        { stopReason: "stop" },
      );
    if (textOfMessage(context.messages[0]).includes(COLLECT_MARKER))
      return fauxAssistantMessage(
        mockCollectReply(textOfMessage(context.messages.at(-1))),
        { stopReason: "stop" },
      );
    const hasCompletedWrite = context.messages.some(
      (message) =>
        message.role === "toolResult" &&
        message.toolName === "doc_write" &&
        !message.isError,
    );
    if (hasCompletedWrite)
      return fauxAssistantMessage("文枢后台进程正在流式写作。", {
        stopReason: "stop",
      });
    if (names.includes("wordhub_echo"))
      return fauxAssistantMessage(
        fauxToolCall("wordhub_echo", {
          text: state.callCount === 1 ? "第一轮" : "第二轮",
        }),
        { stopReason: "toolUse" },
      );
    const fullText = context.messages.map(textOfMessage).join("\n");
    if (fullText.includes("【求和流程自检】") && names.includes("latex_read")) {
      const results = context.messages.filter((m) => m.role === "toolResult");
      const section = "chapters/example.tex";
      const call = (tool: string, args: Record<string, string>) =>
        fauxAssistantMessage(fauxToolCall(tool, args), {
          stopReason: "toolUse",
        });
      const done = (message: string) =>
        fauxAssistantMessage(message, { stopReason: "stop" });
      if (results.some((m) => m.isError)) return done("自检工具调用未成功。");
      if (fullText.includes("任务角色：research")) {
        if (!results.length) return call("workspace_read", { path: "sum.js" });
        if (results.length === 1)
          return call("workspace_read", { path: "result.csv" });
        return done(
          fullText.includes("a + b") && fullText.includes("2,3,5")
            ? "已核对 sum.js 与 result.csv，输入 2 和 3，实测为 5。"
            : "缺少求和依据",
        );
      }
      if (!results.length) return call("latex_read", { path: section });
      if (
        names.includes("latex_write") &&
        fullText.includes("任务角色：write") &&
        results.length === 1 &&
        fullText.includes("实测为 5")
      ) {
        const hash = /sha256:[0-9a-f]{64}/u.exec(
          textOfMessage(results[0]),
        )?.[0];
        if (!hash) return done("缺少章节哈希");
        return call("latex_write", {
          path: section,
          expectedHash: hash,
          content:
            "\\section{整数求和验证}\n根据程序 sum.js 与记录 result.csv，输入 $2$ 和 $3$ 时，实测结果为 $5$。\n",
        });
      }
      return done("已检查求和示例正文。");
    }
    const academicDirMatch = /受控文稿目录：([^\s/]+(?:\/[^\s/]+)*)\//u.exec(
      fullText,
    );
    const isAcademic =
      Boolean(academicDirMatch) ||
      textOfMessage(context.messages[0]).includes("你是文枢的学术");
    const isAcademicWriter =
      isAcademic &&
      names.includes("doc_write") &&
      !fullText.includes("任务角色：edit");
    const hasReadBible = context.messages.some(
      (message) =>
        message.role === "toolResult" && message.toolName === "bible_read",
    );
    if (
      names.includes("bible_read") &&
      !hasReadBible &&
      (state.callCount === 1 || isAcademicWriter)
    )
      return fauxAssistantMessage(
        fauxToolCall("bible_read", { path: "bible.md" }),
        { stopReason: "toolUse" },
      );
    if (
      names.includes("doc_write") &&
      (state.callCount === 2 || (isAcademicWriter && hasReadBible))
    ) {
      const targetPath = isAcademic
        ? `${academicDirMatch?.[1] ?? DEFAULT_MANUSCRIPT_DIR}/${canonicalChapterName(1)}`
        : canonicalChapterPath(1);
      return fauxAssistantMessage(
        fauxToolCall("doc_write", {
          path: targetPath,
          content: isAcademic
            ? "# 第一章 绪论\n\n模拟模式的学术章节正文。"
            : "模拟模式的中文章节正文。",
        }),
        { stopReason: "toolUse" },
      );
    }
    return fauxAssistantMessage("文枢后台进程正在流式写作。", {
      stopReason: "stop",
    });
  };
  faux.setResponses(Array.from({ length: 40 }, () => fauxStep));
  const active = new Map<string, { abort(): void }>();
  type RunContext = {
    store: WordHubStore;
    request: Extract<RuntimeRequest, { type: "run" }>;
    cancelled: boolean;
    finished: boolean;
    waitingApproval?: boolean;
    taskId?: string;
  };
  const runContexts = new Map<string, RunContext>();
  type PendingApproval = {
    toolCallId: string;
    toolName: string;
    args: unknown;
    resolve: (approved: boolean) => void;
  };
  const pendingApprovals = new Map<string, PendingApproval>();
  const restoredApprovals = new Map<string, boolean>();
  const projectService = new ProjectService(options.storageRoot);
  const modelSettings = new ModelSettings(projectService, {
    novel: path.join(
      options.workspaceRoot,
      NOVEL_PROJECT_TYPE.rolePack.directory,
    ),
    academic: path.join(
      options.workspaceRoot,
      ACADEMIC_PROJECT_TYPE.rolePack.directory,
    ),
  });
  /** 把models.json里的自定义Provider注册进Pi；文件损坏时只记录，不阻止启动。 */
  const syncProviders = async () => {
    if (options.models) return;
    try {
      registerCustomProviders(live, await modelSettings.config());
    } catch (error) {
      console.error("[wordhub-worker] 自定义Provider加载失败", error);
    }
  };
  const ready = projectService.init().then(syncProviders);
  const recoverProjectFiles = (id: string) => projectService.store(id);
  const latex = createLatexService({
    storageRoot: options.storageRoot,
    post,
    projectStore: recoverProjectFiles,
    projectFolder: (projectId) => {
      const project = projectService
        .recent()
        .find((item) => item.id === projectId);
      if (!project) throw new Error("项目不存在");
      return project.folderPath;
    },
  });
  const createProject = async (
    request: Extract<RuntimeRequest, { type: "project.create" }>,
  ) => {
    // 必须在链接前判断：链接会写入 .wordhub，之后就不再是空文件夹。
    const fresh = await latex.isFreshFolder(request.folderPath);
    const project = await projectService.create(request);
    await latex.noteProjectLinked(project, fresh);
    return project;
  };
  const support = createRunSupport({
    post,
    modelSettings,
    runContexts,
    markLatexDirty: latex.sourceChanged,
  });
  const { resolveAgent, buildRunContext, createAgentTools } = support;
  const resolveAgentModel = async (
    input: Parameters<ModelSettings["resolve"]>[0],
    mode?: "live" | "mock",
  ) => {
    const resolved = await modelSettings.resolve(input);
    const runtimeModels = mode === "mock" ? mockModels : models;
    const model = runtimeModels.getModel(
      resolved.ref.provider,
      resolved.ref.id,
    );
    if (!model)
      throw new Error(
        `model not found: ${resolved.ref.provider}/${resolved.ref.id}`,
      );
    if (mode !== "mock") await assertAuth(resolved.ref.provider);
    return {
      models: runtimeModels,
      config: resolved.config,
      definition: resolved.definition,
      model,
      reasoning: resolved.ref.reasoning,
    };
  };
  const resolveDraftModel = (projectPath: string, mode?: "live" | "mock") =>
    resolveAgentModel({ agentId: "planner", projectPath }, mode);
  const redactError = (text: string) => redactKeys(text, syncedKeys);
  /** 会话摘要与整理事实都在后台用史官的模型。 */
  const observerDeps = {
    projects: projectService,
    redactError: (text: string) => redactSecrets(redactError(text)),
    post,
    resolveModel: async (projectPath: string, mode: "live" | "mock") => {
      const resolved = await resolveAgentModel(
        { agentId: "observer", projectPath },
        mode,
      );
      const entry = resolved.config.providers
        .find((item) => item.id === resolved.model.provider)
        ?.models.find((item) => item.id === resolved.model.id);
      return { ...resolved, priceKnown: entry?.pricingSource !== "unknown" };
    },
  };
  const summaries = createSessionSummaries({
    ...observerDeps,
    summarizeMock: options.summarizeMock,
  });
  const facts = createFactCollector(observerDeps);
  const decisions = createDecisionService({ projects: projectService, post });
  /** 工作流的各子任务共用一次等待时限。 */
  const summaryDeadlines = new Map<string, number>();
  const waitForSummary = (
    request: RunRequest,
    signal: AbortSignal,
  ): Promise<void> => {
    let deadline = request.workflowId
      ? summaryDeadlines.get(request.workflowId)
      : undefined;
    if (deadline === undefined) {
      deadline = Date.now() + SUMMARY_WAIT_MS;
      if (request.workflowId)
        summaryDeadlines.set(request.workflowId, deadline);
    }
    return summaries.waitForGap(
      request.projectId!,
      request.sessionId!,
      deadline - Date.now(),
      signal,
    );
  };
  /** 普通运行成功结束或工作流进入终态，都算会话里的一轮结束。 */
  const appendRunEvent: AppendRunEvent = (store, request, type, ...rest) => {
    const event = support.appendRunEvent(store, request, type, ...rest);
    const workflowEnded =
      type === "workflow.finished" ||
      type === "workflow.failed" ||
      type === "workflow.cancelled";
    if (workflowEnded) summaryDeadlines.delete(request.runId);
    if (
      workflowEnded ||
      (type === "run.finished" && !request.workflowId && !request.internal)
    )
      summaries.afterTurn(event.projectId, event.sessionId, request.mode);
    return event;
  };
  const intake = createNovelIntakeService({
    projects: projectService,
    append: appendRunEvent,
    resolveDraftModel,
  });
  const academicIntake = createAcademicIntakeService({
    projects: projectService,
    append: appendRunEvent,
    resolveDraftModel,
  });
  function sendResponse(requestId: string, result: unknown): void {
    post({ type: "response", requestId, ok: true, result });
  }
  function sendError(requestId: string, error: unknown): void {
    post({
      type: "response",
      requestId,
      ok: false,
      error: redactKeys(
        error instanceof Error ? error.message : String(error),
        syncedKeys,
      ),
    });
  }

  async function ensureRunContext(
    request: Extract<RuntimeRequest, { type: "run" }>,
  ): Promise<WordHubStore> {
    const linked = await projectService.ensure(request);
    Object.assign(request, {
      projectId: linked.projectId,
      projectPath: linked.projectPath,
      sessionId: linked.sessionId,
    });
    const store = linked.store;
    runContexts.set(request.runId, {
      store,
      request,
      cancelled: false,
      finished: false,
    });
    return store;
  }

  const { runLive } = createRunLoop({
    redactError,
    waitForSummary,
    post,
    models,
    mockModels,
    active,
    runContexts,
    pendingApprovals,
    restoredApprovals,
    ensureRunContext,
    resolveAgent,
    loadModelConfig: (projectPath) => modelSettings.config(projectPath),
    buildRunContext,
    createAgentTools,
    appendRunEvent,
  });
  const workflows = createWorkflowService({
    workspaceRoot: options.workspaceRoot,
    projects: projectService,
    settings: modelSettings,
    run: runLive,
    append: appendRunEvent,
    intake,
    academicIntake,
    checkLatex: options.checkLatex ?? latex.check,
    expandChapter: createChapterExpander({
      append: appendRunEvent,
      resolveModel: (request) => resolveAgentModel(request, request.mode),
      buildContext: support.buildContext,
    }),
    abortRun: (runId) => void handle({ type: "abort", runId }),
  });
  const decideChallenge = async (
    request: Extract<RuntimeRequest, { type: "challenge.decide" }>,
  ) => {
    const located = await workflows.locate(request.workflowId);
    // 同一条质询重复裁决时忽略，否则会把已经结束的工作流重新跑起来
    const latest = located.store
      .listEvents(located.request.projectId!, located.request.sessionId)
      .reverse()
      .find(
        ({ type, runId, payload }) =>
          (type === "escalation.created" || type === "escalation.resolved") &&
          payload.threadId === request.threadId &&
          (runId === request.workflowId ||
            payload.workflowId === request.workflowId),
      );
    if (latest?.type === "escalation.resolved") return;
    appendRunEvent(
      located.store,
      located.request,
      "escalation.resolved",
      { type: "user", id: "user" },
      { threadId: request.threadId, decision: request.decision },
    );
    appendRunEvent(
      located.store,
      located.request,
      "challenge.resolved",
      { type: "user", id: "user" },
      {
        threadId: request.threadId,
        resolution: request.decision === "accept" ? "accepted" : "kept",
      },
    );
    await workflows.continueWorkflow(request.workflowId);
  };
  const intakeAnswer = async (
    request: Extract<RuntimeRequest, { type: "intake.answer" }>,
  ) =>
    isAcademicIntakeId(request.intakeId)
      ? academicIntake.answer(request)
      : intake.answer(request);
  const intakeConfirm = async (
    request: Extract<RuntimeRequest, { type: "intake.confirm" }>,
  ) =>
    isAcademicIntakeId(request.intakeId)
      ? academicIntake.confirm(request)
      : intake.confirm(request);
  const resumeRun = async (runId: string) => {
    for (const project of projectService.recent()) {
      const store = await projectService.store(project.id);
      const run = store.getRun(runId);
      if (run?.status !== "interrupted") continue;
      const started = store
        .listEvents(project.id, run.sessionId)
        .find((event) => event.runId === runId && event.type === "run.started");
      const payload =
        started?.payload && typeof started.payload === "object"
          ? (started.payload as Record<string, unknown>)
          : {};
      await runLive({
        type: "run",
        runId,
        prompt: run.prompt,
        projectId: project.id,
        projectPath: project.folderPath,
        sessionId: run.sessionId,
        agentId:
          typeof payload.agentId === "string" ? payload.agentId : "writer",
        mode: payload.mode === "mock" ? "mock" : "live",
        workflowId:
          typeof payload.workflowId === "string"
            ? payload.workflowId
            : undefined,
        resume: true,
      });
      return;
    }
    throw new Error("没有可继续的中断运行");
  };

  const sameOrigin = (first: string, second?: string): boolean =>
    URL.canParse(first) &&
    second !== undefined &&
    URL.canParse(second) &&
    new URL(first).origin === new URL(second).origin;

  /** 优先用请求里直接填写的密钥，否则用该服务商已保存的密钥或环境变量。 */
  async function providerKey(request: {
    provider?: string;
    apiKey?: string;
  }): Promise<string | undefined> {
    const typed = request.apiKey?.trim();
    if (typed || !request.provider) return typed || undefined;
    const saved = await models.getAuth(request.provider).catch(() => undefined);
    return saved?.auth.apiKey ?? process.env[envVarName(request.provider)];
  }

  async function testConnection(
    request: Extract<RuntimeRequest, { type: "settings.testConnection" }>,
  ): Promise<{
    ok: boolean;
    message: string;
    model?: string;
    latencyMs?: number;
  }> {
    const config = await modelSettings.config(request.projectPath);
    const entry = config.providers.find((item) => item.id === request.provider);
    if (!entry)
      return { ok: false, message: `服务商不可用：${request.provider}` };
    if (!entry.enabled)
      return { ok: false, message: "该服务商已停用，请先启用后再测试连接" };
    const visibleSet = entry.visibleModels
      ? new Set(entry.visibleModels)
      : undefined;
    const pool = entry.models.filter(
      (item) => !visibleSet || visibleSet.has(item.id),
    );
    const candidates = pool.length > 0 ? pool : entry.models;
    // 未指定模型时选输出价格最低且已知价格的模型，避免用贵模型做连通性测试。
    const cheapest = [...candidates]
      .filter((item) => item.pricingSource !== "unknown")
      .sort(
        (x, y) => x.pricing.outputUsdPerMillion - y.pricing.outputUsdPerMillion,
      )[0];
    const modelId = request.model ?? cheapest?.id ?? candidates[0]?.id;
    const model = modelId
      ? models.getModel(request.provider, modelId)
      : undefined;
    if (!model)
      return {
        ok: false,
        message: `服务商或模型不可用：${request.provider}`,
        model: modelId,
      };
    const auth = await models.getAuth(request.provider);
    if (!auth) return { ok: false, message: "尚未配置API密钥", model: modelId };
    const host = new PiAgentHost({
      models,
      model,
      reasoning: "off",
      systemPrompt: "你是连接测试助手。只需回复：连接成功。",
      maxTurns: 1,
      // 测试要尽快给出结果，不等限流退避。
      maxRetries: 0,
      emit: () => undefined,
    });
    const startedAt = Date.now();
    try {
      await host.prompt("连接测试：请回复连接成功。");
      const latencyMs = Math.max(1, Date.now() - startedAt);
      return {
        ok: true,
        message: `连接成功（${modelId}，${latencyMs} ms）。`,
        model: modelId,
        latencyMs,
      };
    } catch (error) {
      const latencyMs = Math.max(1, Date.now() - startedAt);
      const message = error instanceof Error ? error.message : String(error);
      return {
        ok: false,
        message: redactSecrets(message, auth.auth.apiKey),
        model: modelId,
        latencyMs,
      };
    }
  }
  async function failPersistedRun(
    runId: string,
    message: string,
  ): Promise<void> {
    for (const project of projectService.recent()) {
      const store = await projectService.store(project.id);
      const run = store.getRun(runId);
      if (!run) continue;
      store.finishRun(runId, "failed", message);
      store.appendEvent({
        schemaVersion: 1,
        id: createId("evt"),
        projectId: project.id,
        sessionId: run.sessionId,
        runId,
        type: "run.error",
        taskId: `task_${runId}`,
        actor: { type: "system", id: "worker" },
        occurredAt: timestamp(),
        idempotencyKey: `run:${runId}:resume-error`,
        visibility: "room",
        payload: { error: message },
      });
      post({ type: "error", runId, ok: false, error: message });
      return;
    }
  }
  async function resumePersistedApproval(
    runId: string,
    approved: boolean,
  ): Promise<void> {
    for (const project of projectService.recent()) {
      const store = await projectService.store(project.id);
      const run = store.getRun(runId);
      if (run?.status !== "waiting_approval") continue;
      if (!store.latestRunSnapshot(runId))
        throw new Error("该审批没有可恢复的运行快照，请重新发起");
      const started = store
        .listEvents(project.id, run.sessionId)
        .find((event) => event.runId === runId && event.type === "run.started");
      const payload =
        started?.payload && typeof started.payload === "object"
          ? (started.payload as Record<string, unknown>)
          : {};
      const mode = payload.mode === "mock" ? "mock" : "live";
      if (mode !== "mock") {
        const provider =
          typeof payload.provider === "string" ? payload.provider : undefined;
        const ref = (
          await modelSettings
            .resolve({
              agentId:
                typeof payload.agentId === "string"
                  ? payload.agentId
                  : "writer",
              projectPath: project.folderPath,
            })
            .catch(() => undefined)
        )?.ref;
        const needed = provider ?? ref?.provider ?? "deepseek";
        if (!(await models.getAuth(needed))) {
          const message = `${needed}的API密钥未配置，无法恢复这次审批`;
          await failPersistedRun(runId, message);
          throw new Error(message);
        }
      }
      restoredApprovals.set(runId, approved);
      void runLive({
        type: "run",
        runId,
        prompt: run.prompt,
        rawPrompt: run.prompt,
        agentId:
          typeof payload.agentId === "string" ? payload.agentId : "writer",
        model: typeof payload.model === "string" ? payload.model : undefined,
        reasoning:
          typeof payload.reasoning === "string" ? payload.reasoning : undefined,
        mode,
        projectId: project.id,
        projectPath: project.folderPath,
        sessionId: run.sessionId,
        workflowId:
          typeof payload.workflowId === "string"
            ? payload.workflowId
            : undefined,
        resume: true,
      }).catch((error: unknown) => {
        const message = error instanceof Error ? error.message : String(error);
        const context = runContexts.get(runId);
        if (context && !context.finished) {
          context.store.finishRun(runId, "failed", message);
          appendRunEvent(
            context.store,
            context.request,
            "run.error",
            { type: "system", id: "worker" },
            { error: message },
          );
          context.finished = true;
          runContexts.delete(runId);
        }
        post({
          type: "error",
          runId,
          ok: false,
          error: message,
        });
      });
      return;
    }
    throw new Error("该运行没有可恢复的审批");
  }
  const graph = createGraphService({
    projectService,
    modelSettings,
    models,
    mockModels,
    assertAuth,
  });
  const links = createLinkService({
    projectService,
    append: (store, projectId, anchor, type, payload) => {
      appendRunEvent(
        store,
        {
          type: "run",
          runId: anchor.runId,
          projectId,
          sessionId: anchor.sessionId,
          prompt: "",
        },
        type,
        { type: "user", id: "user" },
        payload,
      );
    },
  });
  const handle = createRequestHandler({
    summaries,
    facts,
    decisions,
    latex,
    ready,
    storageRoot: options.storageRoot,
    post,
    sendResponse,
    sendError,
    createProject,
    projectService,
    graph,
    links,
    recoverProjectFiles,
    modelSettings,
    testConnection,
    fetchModels: async (request) => {
      const apiKey = await providerKey(request);
      return fetchRemoteModels({
        baseUrl: request.baseUrl,
        api: request.api,
        apiKey,
      }).catch((error: unknown) => {
        throw new Error(
          redactSecrets(
            error instanceof Error ? error.message : String(error),
            apiKey,
          ),
        );
      });
    },
    probeEndpoint: async (request) =>
      probeEndpoint({
        baseUrl: request.baseUrl,
        model: request.model,
        apiKey: await providerKey(request),
      }),
    detectContextWindow: async (request) => {
      const saved = request.provider
        ? (await modelSettings.config()).providers.find(
            (item) => item.id === request.provider,
          )
        : undefined;
      const typedUrl = request.baseUrl?.trim();
      if (!saved && !typedUrl)
        throw new Error(
          request.provider
            ? `没有这个服务商：${request.provider}`
            : "请先填写 Base URL",
        );
      const preset =
        saved && !isUserDefined(saved)
          ? presetEndpoint(saved.id, request.model.trim())
          : undefined;
      // 没改过地址的预设按模型取官方地址：同一预设的不同协议可能地址不同。
      const official =
        preset &&
        (!saved?.baseUrl || saved.baseUrl === defaultBaseUrlForPreset(saved.id))
          ? preset.baseUrl
          : undefined;
      const savedUrl = official || saved?.baseUrl;
      // 检测会在填表时自动触发，地址可能还没填对；已保存的密钥只发给已保存的那个站点
      const trusted = !typedUrl || sameOrigin(typedUrl, savedUrl);
      return detectContextWindow({
        baseUrl: typedUrl || savedUrl,
        api: request.api ?? saved?.api ?? preset?.api ?? "openai-completions",
        model: request.model,
        provider: preset && saved?.id,
        apiKey:
          request.apiKey?.trim() ||
          (trusted
            ? request.savedApiKey || (await providerKey(request))
            : undefined),
      });
    },
    providerBalance: async (request) => {
      const provider = (await modelSettings.config()).providers.find(
        (item) => item.id === request.provider,
      );
      if (!provider) throw new Error(`没有这个服务商：${request.provider}`);
      const official = isUserDefined(provider)
        ? undefined
        : defaultBaseUrlForPreset(provider.id);
      const baseUrl = provider.baseUrl ?? official;
      return queryProviderBalance({
        baseUrl,
        official: official !== undefined && baseUrl === official,
        apiKey: await providerKey(request),
      });
    },
    providerAuth: async (id) => {
      const check = await models.checkAuth(id);
      return { configured: Boolean(check), source: check?.source };
    },
    reloadProviders: syncProviders,
    resumePersistedApproval,
    pendingApprovals,
    runContexts,
    active,
    appendRunEvent,
    runLive: workflows.start,
    estimate: workflows.estimate,
    decideChallenge,
    intakeAnswer,
    intakeConfirm,
    resumeRun,
  });
  return {
    ready,
    async handle(request: RuntimeRequest): Promise<void> {
      // 密钥同步先于其后到达的所有请求完成，避免请求在密钥写入前读取。
      if (request.type === "credentials.sync") {
        credentialsReady = credentialsReady.then(() =>
          syncCredentials(request.keys),
        );
        await credentialsReady;
        return;
      }
      await credentialsReady;
      // 工作流没有自己的 Agent 运行，由协调器停止其中的任务
      if (request.type === "abort" && workflows.stop(request.runId)) return;
      await handle(request);
    },
    close() {
      summaries.close();
      facts.close();
      for (const running of active.values()) running.abort();
      for (const approval of pendingApprovals.values()) approval.resolve(false);
      projectService.close();
    },
  };
}
