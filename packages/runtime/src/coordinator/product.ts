import { readFile } from "node:fs/promises";
import type { ProjectKind } from "@wordhub/contracts";
import { createId, type WordHubStore } from "@wordhub/store";
import { attachmentEventPayload } from "../attachments.js";
import { loadAcademicConfig } from "../academic/config.js";
import { listLatexFiles, readLatexFile } from "../latex/files.js";
import type { LatexService } from "../latex/service.js";
import { isAcademicIntakePrompt } from "../academic/intake.js";
import type { RunRequest, AppendRunEvent } from "../runs/run-types.js";
import type { ProjectService } from "../projects/service.js";
import type { ModelSettings } from "../models/settings.js";
import { estimateRun } from "../budget/estimate.js";
import { configureRunBudget } from "../budget/hard-limit.js";
import type { ChapterExpander } from "./expand.js";
import { decideNext } from "./graph.js";
import { createLengthGate } from "./length.js";
import {
  createQualityGate,
  isFollowUpTask,
  type QualityContext,
} from "./quality.js";
import { definitionFor, workflowRoute } from "./routing.js";
import { describeThreads, describeUpstream } from "./upstream.js";
import type { WorkflowDefinition } from "./workflow.js";
import { hasPendingEscalation } from "../runs/escalation.js";
import { isNovelIntakePrompt } from "../novel/intake.js";
import { checkEditorText, DEFAULT_EDITOR_RULES } from "../editor/checks.js";
import { analyzeStyle, styleBrief } from "../editor/style-metrics.js";
import { listChapters, readChapter } from "../chapters/service.js";
import {
  CHAPTER_DIRECTORY,
  CHAPTER_PATH_PREFIX,
  chapterNumberTokenInText,
  chapterPathInText,
  normalizeChapterPath,
  parseChapterNumber,
} from "@wordhub/novel";
import { loadProjectPrefs } from "../projects/prefs.js";

export function createWorkflowService(deps: {
  workspaceRoot: string;
  projects: ProjectService;
  settings: ModelSettings;
  run: (request: RunRequest) => Promise<void>;
  append: AppendRunEvent;
  intake?: { start(request: RunRequest): Promise<void> };
  academicIntake?: { start(request: RunRequest): Promise<void> };
  checkLatex: LatexService["check"];
  expandChapter: ChapterExpander;
  /** 中止工作流正在执行的 Agent 运行。 */
  abortRun: (runId: string) => void;
}) {
  const quality = createQualityGate(deps);
  const chapterLength = createLengthGate(deps);
  const driving = new Map<
    string,
    { controller: AbortController; children: Set<string> }
  >();
  const stopped = new Set<string>();
  const challengeEvents = (store: WordHubStore, request: RunRequest) =>
    store.listEvents(request.projectId!, request.sessionId).filter((event) => {
      const payload =
        event.payload && typeof event.payload === "object"
          ? (event.payload as Record<string, unknown>)
          : {};
      return (
        payload.workflowId === request.runId || event.runId === request.runId
      );
    });
  const hasUnresolvedBlockingChallenge = (
    events: ReturnType<typeof challengeEvents>,
  ) => {
    const resolved = new Set(
      events.flatMap((event) => {
        if (
          event.type !== "challenge.resolved" &&
          event.type !== "escalation.resolved"
        )
          return [];
        const payload = event.payload as Record<string, unknown>;
        return typeof payload.threadId === "string" ? [payload.threadId] : [];
      }),
    );
    return events.some((event) => {
      if (event.type !== "challenge.raise") return false;
      const payload = event.payload as Record<string, unknown>;
      return (
        payload.severity === "blocking" &&
        typeof payload.threadId === "string" &&
        !resolved.has(payload.threadId)
      );
    });
  };
  const addTask = (
    store: WordHubStore,
    request: RunRequest,
    definition: WorkflowDefinition,
    node: WorkflowDefinition["nodes"][number],
    details: Record<string, unknown> = {},
  ) => {
    if (definition.nodes.some((candidate) => candidate.id === node.id)) return;
    definition.nodes.push(node);
    const id = `${request.runId}:${node.id}`;
    store.createTask({
      id,
      projectId: request.projectId!,
      sessionId: request.sessionId!,
      runId: request.runId,
      kind: node.kind,
      status: "pending",
      assignedAgent: node.agent,
      dependencies: node.dependencies.map((dep) => `${request.runId}:${dep}`),
      contextSnapshotId: `snap_${id}`,
      attempt: 0,
      maxAttempts: node.maxAttempts ?? 1,
    });
    deps.append(
      store,
      request,
      "task.created",
      { type: "system", id: "coordinator" },
      { ...details, taskId: id, kind: node.kind, assignedAgent: node.agent },
    );
  };
  const appendTaskSucceeded = (
    store: WordHubStore,
    request: RunRequest,
    taskId: string,
  ) =>
    deps.append(
      store,
      request,
      "task.succeeded",
      { type: "system", id: "coordinator" },
      { taskId },
    );
  const checkEditorRevision = async (
    store: WordHubStore,
    request: RunRequest,
    taskId: string,
  ) => {
    const task = store.getTask(taskId);
    const childRunId =
      task?.checkpoint && typeof task.checkpoint.runId === "string"
        ? task.checkpoint.runId
        : undefined;
    const updatedPath = childRunId
      ? store
          .listEvents(request.projectId!, request.sessionId)
          .reverse()
          .find((event) => {
            if (event.runId !== childRunId || event.type !== "file.updated")
              return false;
            const path = (event.payload as Record<string, unknown>).path;
            return (
              typeof path === "string" && path.startsWith(CHAPTER_PATH_PREFIX)
            );
          })
      : undefined;
    const pathFromEvent = updatedPath
      ? (updatedPath.payload as Record<string, unknown>).path
      : undefined;
    const candidates = store
      .listAllRevisions(request.projectId!)
      .filter(
        (candidate) =>
          candidate.status === "current" &&
          candidate.artifactId.startsWith(`file:${CHAPTER_PATH_PREFIX}`) &&
          (typeof pathFromEvent !== "string" ||
            candidate.artifactId === `file:${pathFromEvent}`),
      )
      .sort((left, right) => right.revisionNo - left.revisionNo);
    const revision = candidates[0];
    if (!revision) return;
    const text = await readFile(revision.snapshotPath, "utf8");
    const result = checkEditorText(text, DEFAULT_EDITOR_RULES);
    const styleReport = analyzeStyle(text);
    deps.append(
      store,
      request,
      "editor.check",
      { type: "system", id: "editor-check" },
      {
        workflowId: request.runId,
        taskId,
        path: revision.artifactId.slice("file:".length),
        revisionId: revision.id,
        ok: result.ok,
        metrics: result.metrics,
        violations: result.violations,
        style: {
          index: styleReport.index,
          flags: styleReport.flags.map((flag) => ({
            code: flag.code,
            count: flag.count,
          })),
          metrics: styleReport.metrics,
        },
      },
      `editor-check:${taskId}:${revision.id}`,
    );
  };
  const resolveKind = async (input: {
    projectId?: string;
    projectPath?: string;
  }): Promise<ProjectKind> => {
    if (input.projectId) {
      const record = deps.projects
        .recent()
        .find((project) => project.id === input.projectId);
      if (record) return record.kind;
    }
    return deps.settings.projectKindFor(input.projectPath);
  };
  const resolveDocumentDir = async (
    projectPath: string,
    kind: ProjectKind,
  ): Promise<string> =>
    kind === "academic"
      ? (await loadAcademicConfig(projectPath)).manuscriptDir
      : CHAPTER_DIRECTORY;
  /** 从“定稿 chapters/第三章.md”“定稿 manuscript/第一章.md”或“定稿第三章”里找出要定稿的文稿文件。 */
  const finalizeTarget = async (
    request: RunRequest,
    documentDir = CHAPTER_DIRECTORY,
  ) => {
    const normalizedDir = normalizeChapterPath(documentDir).replace(
      /^\/+|\/+$/gu,
      "",
    );
    const direct =
      normalizedDir === CHAPTER_DIRECTORY
        ? chapterPathInText(request.prompt)
        : request.prompt.match(
            new RegExp(
              `${normalizedDir.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&")}/[^\\s"“”'，。；;]+?\\.(?:md|markdown|txt)`,
              "iu",
            ),
          )?.[0];
    const chapters = await listChapters(request.projectPath!, normalizedDir);
    if (direct) return chapters.find((chapter) => chapter.path === direct);
    const token = chapterNumberTokenInText(request.prompt, "章回节");
    const number = token ? parseChapterNumber(token) : undefined;
    const markdownTarget =
      number === undefined
        ? undefined
        : chapters.find((chapter) => chapter.number === number);
    if (markdownTarget || chapters.length > 0 || !request.projectPath)
      return markdownTarget;
    const latexChapters = (await listLatexFiles(request.projectPath)).files
      .map((file) => {
        const match = /^chapters\/(\d+)[-_].+\.tex$/iu.exec(file.path);
        return match?.[1]
          ? {
              path: file.path,
              number: parseChapterNumber(match[1]),
              format: "latex" as const,
            }
          : undefined;
      })
      .filter(
        (
          file,
        ): file is {
          path: string;
          number: number;
          format: "latex";
        } => file?.number !== undefined,
      );
    const directTex = /chapters\/[\w.-]+\.tex/iu.exec(request.prompt)?.[0];
    if (directTex)
      return latexChapters.find((chapter) => chapter.path === directTex);
    return number === undefined
      ? undefined
      : latexChapters.find((chapter) => chapter.number === number);
  };
  /** 史官/记录员成功后记下“定稿”：路径与当时的内容哈希，之后可判断定稿后是否又改过。 */
  const recordFinalization = async (
    store: WordHubStore,
    request: RunRequest,
    documentDir = CHAPTER_DIRECTORY,
  ) => {
    const target = await finalizeTarget(request, documentDir);
    if (!target) return;
    const contentHash = !("format" in target)
      ? (await readChapter(request.projectPath!, target.path, documentDir))
          .contentHash
      : (await readLatexFile(request.projectPath!, target.path)).contentHash;
    deps.append(
      store,
      request,
      "chapter.finalized",
      { type: "user", id: "user" },
      {
        chapter: target.path,
        contentHash,
        workflowId: request.runId,
      },
    );
  };
  const expandChallenge = (
    store: WordHubStore,
    request: RunRequest,
    definition: WorkflowDefinition,
  ) => {
    const events = challengeEvents(store, request);
    const raised = events.some(
      (event) =>
        event.type === "challenge.raise" &&
        (event.payload as Record<string, unknown>).severity === "blocking",
    );
    const escalated = events.some(
      (event) => event.type === "escalation.created",
    );
    if (
      !raised ||
      escalated ||
      definition.nodes.some((node) => node.id === "challenge-reply-1")
    )
      return;
    const reviewer = definition.nodes.find((node) => node.kind === "review");
    if (!reviewer) return;
    addTask(store, request, definition, {
      id: "challenge-reply-1",
      agent: "writer",
      kind: "challenge.reply",
      dependencies: [reviewer.id],
      status: "pending",
      maxAttempts: 1,
    });
    addTask(store, request, definition, {
      id: "challenge-review-2",
      agent: "reviewer",
      kind: "review",
      dependencies: ["challenge-reply-1"],
      status: "pending",
      maxAttempts: 1,
    });
    addTask(store, request, definition, {
      id: "challenge-reply-2",
      agent: "writer",
      kind: "challenge.reply",
      dependencies: ["challenge-review-2"],
      status: "pending",
      maxAttempts: 1,
    });
    addTask(store, request, definition, {
      id: "challenge-final-review",
      agent: "reviewer",
      kind: "review",
      dependencies: ["challenge-reply-2"],
      status: "pending",
      maxAttempts: 1,
    });
    addTask(store, request, definition, {
      id: "rework",
      agent: "writer",
      kind: "rework",
      dependencies: ["challenge-final-review"],
      status: "pending",
      maxAttempts: 1,
    });
  };
  const ensureEscalations = (
    store: WordHubStore,
    request: RunRequest,
    nodeId: string,
  ) => {
    if (nodeId !== "challenge-final-review") return;
    const events = challengeEvents(store, request);
    const resolved = new Set(
      events.flatMap((event) => {
        if (
          event.type !== "challenge.resolved" &&
          event.type !== "escalation.resolved"
        )
          return [];
        const threadId = (event.payload as Record<string, unknown>).threadId;
        return typeof threadId === "string" ? [threadId] : [];
      }),
    );
    const escalated = new Set(
      events.flatMap((event) => {
        if (event.type !== "escalation.created") return [];
        const threadId = (event.payload as Record<string, unknown>).threadId;
        return typeof threadId === "string" ? [threadId] : [];
      }),
    );
    const blocking = new Map<string, number>();
    for (const event of events) {
      if (event.type !== "challenge.raise") continue;
      const payload = event.payload as Record<string, unknown>;
      if (
        payload.severity !== "blocking" ||
        typeof payload.threadId !== "string"
      )
        continue;
      blocking.set(
        payload.threadId,
        Math.max(
          Number(payload.round ?? 1),
          blocking.get(payload.threadId) ?? 0,
        ),
      );
    }
    for (const [threadId, round] of blocking) {
      if (resolved.has(threadId) || escalated.has(threadId)) continue;
      deps.append(
        store,
        request,
        "escalation.created",
        { type: "system", id: "coordinator" },
        {
          threadId,
          round: Math.max(2, round),
          reason: "质询经过两轮仍未解决，请用户裁决。",
        },
      );
    }
  };
  const locate = async (id: string) => {
    for (const project of deps.projects.recent()) {
      const store = await deps.projects.store(project.id);
      const event = store
        .listEvents(project.id)
        .find((e) => e.type === "workflow.started" && e.runId === id);
      if (event) {
        const definition = event.payload.definition as WorkflowDefinition;
        const known = new Set(definition.nodes.map((node) => node.id));
        for (const task of store.listTasks(id)) {
          const nodeId = task.id.startsWith(`${id}:`)
            ? task.id.slice(id.length + 1)
            : task.id;
          if (known.has(nodeId)) continue;
          definition.nodes.push({
            id: nodeId,
            agent: task.assignedAgent ?? "writer",
            kind: task.kind,
            dependencies: task.dependencies.map((dependency) =>
              dependency.startsWith(`${id}:`)
                ? dependency.slice(id.length + 1)
                : dependency,
            ),
            status: "pending",
            maxAttempts: task.maxAttempts ?? 1,
          });
          known.add(nodeId);
        }
        return {
          store,
          kind: project.kind,
          request: {
            type: "run",
            runId: id,
            projectId: project.id,
            projectPath: project.folderPath,
            sessionId: event.sessionId,
            prompt: String(event.payload.prompt),
            mode: event.payload.mode as RunRequest["mode"],
            workflow: event.payload.workflow as RunRequest["workflow"],
          } as RunRequest,
          definition,
        };
      }
    }
    throw new Error("工作流不存在");
  };
  async function estimate(
    input: Pick<
      RunRequest,
      "prompt" | "agentId" | "projectPath" | "workflow" | "rawPrompt"
    >,
  ) {
    const kind = await deps.settings.projectKindFor(input.projectPath);
    const route = workflowRoute(input, kind);
    const definition = route
      ? await definitionFor(deps.workspaceRoot, route, kind)
      : undefined;
    const nodes = definition?.nodes ?? [
      { id: input.agentId ?? "planner", agent: input.agentId ?? "planner" },
    ];
    const config = await deps.settings.config(input.projectPath);
    const tasks = await Promise.all(
      nodes.map(async (node) => ({
        id: node.id,
        model: (
          await deps.settings.resolve({
            agentId: node.agent,
            projectPath: input.projectPath,
          })
        ).ref,
        contextTokens: Math.max(1, Math.ceil(input.prompt.length / 2)) + 2500,
      })),
    );
    return {
      ...estimateRun(tasks, config),
      workflow: route,
      label: definition?.label ?? "Agent运行",
    };
  }
  /** 检查本身出错也不能让已写好的章节失败。 */
  const followUp = async (context: QualityContext): Promise<boolean> => {
    try {
      return await quality.next(context);
    } catch (error) {
      console.error("[wordhub-worker] 章节收尾检查失败", error);
      return false;
    }
  };
  /** 核对或补写出错时保留已写好的稿子，照常往下走。 */
  const keepDraft = (error: unknown) =>
    console.error("[wordhub-worker] 章节字数核对失败", error);
  const cancel = (store: WordHubStore, request: RunRequest) => {
    const reason = "工作流已停止";
    for (const task of store.listTasks(request.runId)) {
      if (["succeeded", "failed", "cancelled", "blocked"].includes(task.status))
        continue;
      store.updateTask(task.id, { status: "cancelled" });
      deps.append(
        store,
        request,
        "task.blocked",
        { type: "system", id: "coordinator" },
        { taskId: task.id, reason },
      );
    }
    store.finishRun(request.runId, "cancelled");
    deps.append(
      store,
      request,
      "workflow.cancelled",
      { type: "system", id: "coordinator" },
      { reason },
    );
  };
  async function drive(
    store: WordHubStore,
    request: RunRequest,
    definition: WorkflowDefinition,
    kind: ProjectKind = "novel",
  ) {
    if (driving.has(request.runId)) return;
    const active = {
      controller: new AbortController(),
      children: new Set<string>(),
    };
    driving.set(request.runId, active);
    const qualityContext: QualityContext = {
      store,
      request,
      kind,
      signal: active.controller.signal,
      addTask: (node, details) =>
        addTask(store, request, definition, node, details),
    };
    const isAcademic = kind === "academic";
    const documentDir = request.projectPath
      ? await resolveDocumentDir(request.projectPath, kind)
      : CHAPTER_DIRECTORY;
    const latexProject =
      isAcademic && request.projectPath
        ? (
            await listLatexFiles(request.projectPath).catch(() => ({
              files: [],
            }))
          ).files.some((file) => /^chapters\/.+\.tex$/iu.test(file.path))
        : false;
    try {
      await chapterLength.settle({ store, request }).catch(keepDraft);
      while (!stopped.has(request.runId)) {
        const tasks = store.listTasks(request.runId);
        const next = decideNext({
          tasks,
          running: tasks
            .filter(
              (t) => t.status === "running" || t.status === "waiting_approval",
            )
            .map((t) => t.id),
          concurrency: 2,
        });
        const unresolved = hasUnresolvedBlockingChallenge(
          challengeEvents(store, request),
        );
        const ready = next.ready.filter((task) => {
          const node = definition.nodes.find(
            (candidate) => `${request.runId}:${candidate.id}` === task.id,
          );
          return !(unresolved && node?.kind === "rework");
        });
        for (const blockedId of next.blocked) {
          const blocked = tasks.find((task) => task.id === blockedId);
          if (!blocked || blocked.status === "blocked") continue;
          store.updateTask(blockedId, { status: "blocked" });
          deps.append(
            store,
            request,
            "task.blocked",
            { type: "system", id: "coordinator" },
            { taskId: blockedId, reason: "上游任务未成功完成" },
          );
        }
        const workflowEvents = store.listEvents(
          request.projectId!,
          request.sessionId,
        );
        const pendingEscalation = hasPendingEscalation(
          workflowEvents,
          new Set([request.runId]),
        );
        const hasRunningTask = tasks.some(
          (task) =>
            task.status === "running" || task.status === "waiting_approval",
        );
        const finish = (current: typeof tasks) => {
          const success = current.every(
            (task) => task.status === "succeeded" || isFollowUpTask(task.kind),
          );
          store.finishRun(request.runId, success ? "succeeded" : "failed");
          deps.append(
            store,
            request,
            success ? "workflow.finished" : "workflow.failed",
            { type: "system", id: "coordinator" },
            {
              tasks: current.map((task) => ({
                id: task.id,
                status: task.status,
              })),
            },
          );
        };
        if (!ready.length) {
          if (next.blocked.length) continue;
          // 单独发起的检查没有预设节点，任务列表一开始是空的
          if (next.terminal || !tasks.length) {
            const written = tasks.every(
              (task) =>
                task.status === "succeeded" || isFollowUpTask(task.kind),
            );
            if (written && (await followUp(qualityContext))) continue;
            if (stopped.has(request.runId)) break;
            finish(tasks);
          } else if (!hasRunningTask && !pendingEscalation) {
            // 兜底收口：没有任何执行中的任务，也没有待决裁决时，不能让父运行永久 running。
            // 若仍有悬空节点，将其标记为 blocked，并以失败终态结束，保持任务与运行状态一致。
            for (const task of tasks) {
              if (task.status !== "pending" && task.status !== "ready")
                continue;
              store.updateTask(task.id, { status: "blocked" });
              deps.append(
                store,
                request,
                "task.blocked",
                { type: "system", id: "coordinator" },
                { taskId: task.id, reason: "没有可执行任务且没有待决裁决" },
              );
            }
            finish(store.listTasks(request.runId));
          }
          return;
        }
        await Promise.all(
          ready.map(async (task) => {
            const node = definition.nodes.find(
              (n) => `${request.runId}:${n.id}` === task.id,
            )!;
            const runId = createId("run");
            active.children.add(runId);
            store.updateTask(task.id, {
              status: "running",
              attempt: (task.attempt ?? 0) + 1,
              checkpoint: { runId },
            });
            const upstreamEvents = store
              .listEvents(request.projectId!, request.sessionId)
              .filter(
                (e) =>
                  tasks.some(
                    (t) =>
                      node.dependencies.includes(t.id.split(":").at(-1)!) &&
                      e.runId === t.checkpoint?.runId,
                  ) && ["file.updated", "run.finished"].includes(e.type),
              );
            const threads = describeThreads(
              challengeEvents(store, request).filter(
                (event) =>
                  event.type.startsWith("challenge.") ||
                  event.type.startsWith("escalation."),
              ),
              { keepAdjudicated: node.kind === "rework" },
            );
            // 编辑节点：小说项目把写手产出的章节过一遍静态“机器味”检查，把标出的位置交给编辑改写。
            // 检查需要正文，因此用原始事件，不用提示词里的引用
            const writtenChapter = !isAcademic
              ? (upstreamEvents
                  .map((event) => event.payload)
                  .filter(
                    (output) =>
                      typeof (output as { content?: unknown }).content ===
                        "string" &&
                      String((output as { path?: unknown }).path).startsWith(
                        CHAPTER_PATH_PREFIX,
                      ),
                  )
                  .at(-1) as { content: string } | undefined)
              : undefined;
            const styleHint =
              !isAcademic &&
              node.kind === "edit" &&
              writtenChapter &&
              // 文风评测用开关：对照组不给编辑附静态检查清单
              process.env.WORDHUB_DISABLE_STYLE_HINT !== "1"
                ? styleBrief(analyzeStyle(writtenChapter.content))
                : "";
            const finalizeChapterPath =
              node.kind === "observe"
                ? (await finalizeTarget(request, documentDir))?.path
                : undefined;
            const observerRole = isAcademic ? "记录员" : "史官";
            const latexInstructions = latexProject
              ? "本学术项目使用 LaTeX：用 workspace.tree 定位章节文件，用 latex.read 获取当前正文和哈希；只允许修改 chapters/ 下的 .tex 正文，使用 latex.write 提交且等待用户审批。不得修改 main.tex、ustcsetup.tex、.bib、.cls、.sty 或其他文件。"
              : "";
            const nodePrompt = () =>
              `${request.prompt}\n任务节点：${node.id}。任务角色：${node.kind}。只执行本节点职责。${latexInstructions}${node.kind === "research" ? "你严格只读：先查阅设定、大纲、参考库与已有文稿，输出带来源锚点的调研摘要，不修改任何文件。代码/实验依据要注明版本、环境、命令、输入与结果，缺项标为未知。" : ""}${node.kind === "edit" ? `读取写手已写入的文稿，在同一文件润色；先读取最新正文及哈希。${styleHint}` : ""}${node.kind === "challenge.reply" ? "下方已提供完整质询线程，不要搜索线程ID。必须用其中的threadId调用challenge.reply回应；接受时先用doc.write或latex.write把修订落盘，反驳时说明证据。成功回应后立即总结。" : ""}${node.id.startsWith("challenge-") && node.kind === "review" ? "复核下方质询与写手回复。已解决则调用challenge.reply，使用原threadId和disposition=accept；仍有矛盾则用原threadId再次调用challenge.raise。不得创建新线程代替复核。" : ""}${node.kind === "observe" ? `定稿文稿：${finalizeChapterPath ?? "见任务描述中的章号或路径"}。按${observerRole}职责：用fact.propose提出带逐字原文锚点的待确认记录，最后用chapter.summarize写本节摘要，然后停止。` : ""}${node.kind === "rework" ? "依据已裁决的质询修改文稿，先读取最新正文和设定，再使用匹配格式的受控写入工具写回同一路径并等待审批。" : ""}\n质询与裁决上下文：${JSON.stringify(threads)}\n上游产物（只给引用，不含正文；需要正文时用 doc.read 或 latex.read 读取该路径的最新文件）：${JSON.stringify(describeUpstream(upstreamEvents))}\n文稿路径以doc.read读取${documentDir}目录清单为准；LaTeX 章节路径以 workspace.tree 和 latex.read 返回为准。沿用实际文件名；成功写入一次后简要报告并停止调用工具。`;
            const child: RunRequest = {
              ...request,
              runId,
              workflow: undefined,
              workflowId: request.runId,
              nodeId: node.id,
              taskId: task.id,
              taskKind: node.kind,
              agentId: node.agent,
              rawPrompt: undefined,
              internal: true,
            };
            try {
              const prompt = isFollowUpTask(node.kind)
                ? await quality.prompt(qualityContext, node)
                : nodePrompt();
              await deps.run({ ...child, prompt });
            } catch (error) {
              // Agent运行通常已持久化错误与任务失败；修正任务在启动前出错时在这里补记。
              if (
                isFollowUpTask(node.kind) &&
                store.getTask(task.id)?.status === "running"
              )
                store.updateTask(task.id, {
                  status: "failed",
                  checkpoint: {
                    error:
                      error instanceof Error ? error.message : String(error),
                  },
                });
            } finally {
              active.children.delete(runId);
            }
            if (
              node.kind === "write" &&
              store.getTask(task.id)?.status === "succeeded" &&
              !store
                .listEvents(request.projectId!, request.sessionId)
                .some(
                  (event) =>
                    event.type === "file.updated" &&
                    event.payload.workflowId === request.runId,
                )
            ) {
              // 写手只回了话、没有落笔：后面的角色无稿可改，如实收在这里。
              const reason = "没有写入文稿，请看它的说明后再发起";
              store.updateTask(task.id, {
                status: "failed",
                checkpoint: { runId, error: reason },
              });
              deps.append(
                store,
                request,
                "task.failed",
                { type: "system", id: "coordinator" },
                {
                  taskId: task.id,
                  kind: node.kind,
                  assignedAgent: node.agent,
                  reason,
                },
              );
            }
            if (
              !isAcademic &&
              node.kind === "write" &&
              store.getTask(task.id)?.status === "succeeded"
            )
              await chapterLength
                .ensure({ store, request }, child, active.controller.signal)
                .catch(keepDraft);
            if (
              !isAcademic &&
              node.kind === "edit" &&
              store.getTask(task.id)?.status === "succeeded"
            )
              await checkEditorRevision(store, request, task.id);
            if (
              node.kind === "observe" &&
              store.getTask(task.id)?.status === "succeeded"
            )
              await recordFinalization(store, request, documentDir);
            ensureEscalations(store, request, node.id);
            expandChallenge(store, request, definition);
            const allEvents = challengeEvents(store, request);
            const resolved = allEvents.some(
              (event) =>
                event.type === "challenge.resolved" &&
                (event.payload as Record<string, unknown>).threadId,
            );
            if (resolved && !hasUnresolvedBlockingChallenge(allEvents))
              for (const pending of store.listTasks(request.runId)) {
                if (
                  pending.status === "pending" &&
                  pending.id.includes(":challenge-")
                ) {
                  store.updateTask(pending.id, { status: "succeeded" });
                  appendTaskSucceeded(store, request, pending.id);
                }
              }
          }),
        );
      }
      if (stopped.has(request.runId)) cancel(store, request);
    } finally {
      driving.delete(request.runId);
      stopped.delete(request.runId);
    }
  }
  async function start(request: RunRequest) {
    const kind = await resolveKind(request);
    const route = workflowRoute(request, kind);
    if (!route) {
      if (
        kind === "novel" &&
        deps.intake &&
        request.agentId === "planner" &&
        !request.attachments?.length &&
        isNovelIntakePrompt(request.prompt)
      )
        return deps.intake.start(request);
      if (
        kind === "academic" &&
        deps.academicIntake &&
        request.agentId === "planner" &&
        !request.attachments?.length &&
        isAcademicIntakePrompt(request.prompt)
      )
        return deps.academicIntake.start(request);
      return deps.run(request);
    }
    const linked = await deps.projects.ensure(request);
    Object.assign(request, {
      projectId: linked.projectId,
      projectPath: linked.projectPath,
      sessionId: linked.sessionId,
      workflow: route,
    });
    const definition = await definitionFor(
      deps.workspaceRoot,
      route,
      linked.kind,
    );
    if (
      (route === "finalize-chapter" || route === "finalize-section") &&
      (await loadProjectPrefs(linked.projectPath)).autoReviewOnFinalize
    )
      definition.nodes.push({
        id: "reviewer",
        kind: "review",
        agent: "reviewer",
        dependencies: ["observer"],
        status: "pending",
        maxAttempts: 1,
      });
    const preview = await estimate(request);
    await configureRunBudget(linked.store, request);
    linked.store.startRun({
      projectId: linked.projectId,
      sessionId: linked.sessionId,
      runId: request.runId,
      prompt: request.prompt,
    });
    deps.append(
      linked.store,
      request,
      "chat.user_message",
      { type: "user", id: "user" },
      {
        text: request.rawPrompt ?? request.prompt,
        ...attachmentEventPayload(request.attachments),
      },
      `prompt:${request.runId}`,
    );
    deps.append(
      linked.store,
      request,
      "workflow.started",
      { type: "system", id: "coordinator" },
      {
        workflow: route,
        definition,
        prompt: request.prompt,
        mode: request.mode ?? "live",
        estimate: preview,
        projectId: linked.projectId,
        sessionId: linked.sessionId,
        label: definition.label,
      },
    );
    for (const node of definition.nodes) {
      const id = `${request.runId}:${node.id}`;
      linked.store.createTask({
        id,
        projectId: linked.projectId,
        sessionId: linked.sessionId,
        runId: request.runId,
        kind: node.kind,
        status: "pending",
        assignedAgent: node.agent,
        dependencies: node.dependencies.map((dep) => `${request.runId}:${dep}`),
        contextSnapshotId: `snap_${id}`,
        attempt: 0,
        maxAttempts: node.maxAttempts ?? 1,
      });
      deps.append(
        linked.store,
        request,
        "task.created",
        { type: "system", id: "coordinator" },
        { taskId: id, kind: node.kind, assignedAgent: node.agent },
      );
    }
    await drive(linked.store, request, definition, linked.kind);
  }
  async function continueWorkflow(id: string) {
    const located = await locate(id);
    const resolution = located.store
      .listEvents(located.request.projectId!, located.request.sessionId)
      .reverse()
      .find((event) => event.type === "escalation.resolved");
    const decision =
      resolution?.payload && typeof resolution.payload === "object"
        ? (resolution.payload as Record<string, unknown>).decision
        : undefined;
    for (const task of located.store.listTasks(id))
      if (task.status === "waiting_approval") {
        located.store.updateTask(task.id, { status: "succeeded" });
        appendTaskSucceeded(located.store, located.request, task.id);
      }
    if (decision === "keep")
      for (const task of located.store.listTasks(id))
        if (task.status === "pending" && task.kind === "rework") {
          located.store.updateTask(task.id, { status: "succeeded" });
          appendTaskSucceeded(located.store, located.request, task.id);
        }
    stopped.delete(id);
    await drive(
      located.store,
      located.request,
      located.definition,
      located.kind,
    );
  }
  /** 停止正在推进的工作流，连同其中的编译和 Agent 运行；不在推进时返回 false。 */
  function stop(id: string): boolean {
    const active = driving.get(id);
    if (!active) return false;
    stopped.add(id);
    active.controller.abort();
    for (const runId of active.children) deps.abortRun(runId);
    return true;
  }
  return { start, estimate, continueWorkflow, locate, stop };
}
