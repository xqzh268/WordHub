import { createId, timestamp, WordHubStore } from "@wordhub/store";
import { DEFAULT_MANUSCRIPT_DIR } from "@wordhub/academic";
import type { Actor, Event } from "@wordhub/contracts";
import {
  CHAPTER_DIRECTORY,
  canonicalChapterName,
  canonicalChapterPath,
  chapterNumbersInText,
  normalizeChapterPath,
} from "@wordhub/novel";
import { loadAcademicConfig } from "../academic/config.js";
import type { RuntimeRequest } from "./executor-types.js";
import type { ModelSettings } from "../models/settings.js";
import { projectContext } from "../context/project.js";
import { estimateTokens } from "../context/builder.js";
import type { ModelWindow } from "../context/window.js";
import { projectTools } from "../tools/project.js";
import type { AgentDefinition } from "../types.js";

type ContextOptions = {
  supportsImages?: boolean;
  window?: ModelWindow;
  maxTokens?: number;
};

type SupportDeps = {
  post: (message: Record<string, unknown>) => void;
  modelSettings: ModelSettings;
  runContexts: Map<string, { taskId?: string }>;
  markLatexDirty?: (projectId: string) => Promise<void>;
};

export function expectedChapterPathForRequest(
  request: Extract<RuntimeRequest, { type: "run" }>,
  definition: AgentDefinition,
  documentDir = CHAPTER_DIRECTORY,
): string | undefined {
  const isWriterTask =
    request.agentId === "writer" ||
    ["write", "edit", "rework"].includes(request.taskKind ?? "");
  if (!isWriterTask || !definition.tools.includes("doc.write"))
    return undefined;
  // 提示里出现多个章号（如“参考第二章写第三章”）时无法确定目标，不施加约束。
  const numbers = new Set(chapterNumbersInText(request.prompt, "章回"));
  const [number] = numbers;
  if (numbers.size !== 1 || number === undefined) return undefined;
  const normalizedDir = normalizeChapterPath(documentDir).replace(
    /^\/+|\/+$/gu,
    "",
  );
  return normalizedDir === CHAPTER_DIRECTORY
    ? canonicalChapterPath(number)
    : `${normalizedDir}/${canonicalChapterName(number)}`;
}

export function createRunSupport(deps: SupportDeps) {
  const { post, modelSettings, runContexts } = deps;
  async function resolveProjectRuntime(projectPath?: string) {
    const projectKind = await modelSettings.projectKindFor(projectPath);
    const academicConfig =
      projectKind === "academic" && projectPath
        ? await loadAcademicConfig(projectPath)
        : undefined;
    const documentDir =
      projectKind === "academic"
        ? (academicConfig?.manuscriptDir ?? DEFAULT_MANUSCRIPT_DIR)
        : CHAPTER_DIRECTORY;
    return { projectKind, academicConfig, documentDir };
  }
  async function resolveAgent(
    request: Extract<RuntimeRequest, { type: "run" }>,
  ) {
    const resolved = await modelSettings.resolve(request);
    return {
      definition: resolved.definition,
      modelRef: resolved.ref,
      fallbackRef: resolved.definition.fallback,
    };
  }
  async function buildContext(
    request: Extract<RuntimeRequest, { type: "run" }>,
    store: WordHubStore,
    definition: AgentDefinition,
    options: ContextOptions = {},
  ) {
    const { projectKind, academicConfig, documentDir } =
      await resolveProjectRuntime(request.projectPath);
    return projectContext({
      store,
      projectId: request.projectId!,
      sessionId: request.sessionId!,
      projectPath: request.projectPath!,
      runId: request.runId,
      workflowId: request.workflowId,
      prompt: request.prompt,
      agent: definition,
      projectKind,
      documentDir,
      academicConfig,
      attachments: request.attachments,
      ...options,
    });
  }
  async function buildRunContext(
    request: Extract<RuntimeRequest, { type: "run" }>,
    store: WordHubStore,
    definition: AgentDefinition,
    options?: ContextOptions,
  ) {
    const context = await buildContext(request, store, definition, options);
    const manifest = context.manifest.map((item) => ({
      id: item.id,
      kind: item.kind,
      ...(item.sourcePath !== undefined ? { sourcePath: item.sourcePath } : {}),
      ...(item.tokenBudget !== undefined
        ? { tokenBudget: item.tokenBudget }
        : {}),
      estimatedTokens: item.estimatedTokens,
      ...(item.truncated ? { truncated: true } : {}),
      ...(item.includedTurns !== undefined
        ? { includedTurns: item.includedTurns }
        : {}),
      ...(item.omittedTurns !== undefined
        ? { omittedTurns: item.omittedTurns }
        : {}),
      ...(item.excerptedTurns !== undefined
        ? { excerptedTurns: item.excerptedTurns }
        : {}),
      ...(item.coveredTurns !== undefined
        ? { coveredTurns: item.coveredTurns }
        : {}),
      ...(item.entries !== undefined ? { entries: item.entries } : {}),
      ...(item.omittedEntries !== undefined
        ? { omittedEntries: item.omittedEntries }
        : {}),
    }));
    manifest.push({
      id: "current-prompt",
      kind: "custom",
      estimatedTokens: estimateTokens(request.prompt),
    });
    appendRunEvent(
      store,
      request,
      "context.injected",
      { type: "system", id: "context" },
      {
        manifest,
        estimatedTokens: context.estimatedTokens,
      },
    );
    return context;
  }
  async function createAgentTools(
    request: Extract<RuntimeRequest, { type: "run" }>,
    store: WordHubStore,
    definition: AgentDefinition,
  ) {
    const { projectKind, academicConfig, documentDir } =
      await resolveProjectRuntime(request.projectPath);
    return projectTools({
      store,
      projectId: request.projectId!,
      sessionId: request.sessionId!,
      runId: request.runId,
      workflowId: request.workflowId,
      projectPath: request.projectPath!,
      agent: definition,
      projectKind,
      documentDir,
      academicMounts: academicConfig?.mounts,
      markLatexDirty: deps.markLatexDirty,
      expectedChapterPath: expectedChapterPathForRequest(
        request,
        definition,
        documentDir,
      ),
      approved: new Map(),
      event: (type, payload) =>
        appendRunEvent(
          store,
          request,
          type,
          { type: "agent", id: definition.name },
          payload,
        ).id,
    }).tools;
  }
  function appendRunEvent(
    store: WordHubStore,
    request: Extract<RuntimeRequest, { type: "run" }>,
    type: string,
    actor: Actor,
    payload: Record<string, unknown>,
    idempotencyKey?: string,
  ): Event {
    const eventPayload = request.workflowId
      ? { ...payload, workflowId: request.workflowId }
      : payload;
    const event = store.appendEvent({
      schemaVersion: 1,
      id: createId("evt"),
      projectId: request.projectId!,
      sessionId: request.sessionId!,
      runId: request.runId,
      type,
      // 写手运行结束后补写的事件，仍归到写手的任务
      taskId: runContexts.get(request.runId)?.taskId ?? request.taskId,
      actor,
      occurredAt: timestamp(),
      idempotencyKey,
      visibility: "room",
      payload: eventPayload,
    });
    const compatibility: Record<string, string> = {
      "run.text_delta": "run.text",
      "run.tool_started": "run.tool_execution_start",
      "run.tool_finished": "run.tool_execution_end",
      "run.error": "error",
    };
    post({
      type: compatibility[type] ?? type,
      runId: request.runId,
      workflowId: request.workflowId,
      sessionId: request.sessionId,
      actorId: actor.id,
      event,
      ...eventPayload,
    });
    return event;
  }

  return {
    resolveAgent,
    buildContext,
    buildRunContext,
    createAgentTools,
    appendRunEvent,
  };
}
