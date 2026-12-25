import { readFile, realpath, stat } from "node:fs/promises";
import path from "node:path";
import { isEditableDocumentPath } from "@wordhub/academic";
import {
  CHAPTER_DIRECTORY,
  CHAPTER_PATH_PREFIX,
  isEditableChapterPath,
  normalizeChapterPath,
} from "@wordhub/novel";
import {
  type AcademicMount,
  loadAcademicConfig,
  saveAcademicConfig,
} from "../academic/config.js";
import { extractAttachmentText } from "../attachments.js";
import {
  exportAcademicTemplateDocx,
  inspectDocxTemplate,
} from "../academic/docx-template.js";
import {
  createMountId,
  listWorkspaceTree,
  readWorkspaceFile,
  searchWorkspace,
} from "../academic/workspace.js";
import {
  STYLE_SAMPLES_FILE,
  STYLE_SAMPLE_LIMITS,
  addStyleSample,
  parseStyleSamples,
  removeStyleSample,
} from "../references/style.js";
import {
  deleteReference,
  importReference,
  listReferences,
  quoteFromRange,
  readReferenceChapter,
  searchReferences,
} from "../references/library.js";
import {
  addAnnotation,
  coverFile,
  createCollection,
  deleteAnnotation,
  deleteCollection,
  findSimilarGroups,
  listAnnotations,
  listCollections,
  recordOpened,
  renameCollection,
  updateAnnotation,
  updateReference,
} from "../references/shelf.js";
import type { ReferenceMeta } from "../references/types.js";
import { contentHash } from "@wordhub/store";
import {
  agentCatalogFor,
  deleteProjectAgent,
  readProjectAgentForm,
  saveProjectAgent,
} from "../agents/custom.js";
import { PRESET_FONTS, listInstalledFonts } from "../export/fonts.js";
import { exportChapters } from "../export/run.js";
import {
  ControlledFileWriter,
  WordHubStore,
  projectChat,
  timestamp,
} from "@wordhub/store";
import {
  projectAliases,
  projectFacts,
  projectFinalized,
  projectKnowledge,
  projectSummaries,
  type CommandResults,
} from "@wordhub/contracts";
import {
  listChapters,
  readChapter,
  watchChapters,
} from "../chapters/service.js";
import { loadProjectPrefs, saveProjectPrefs } from "../projects/prefs.js";
import type { RuntimeRequest } from "./executor-types.js";
import type {
  RunContext,
  PendingApproval,
  AppendRunEvent,
} from "./run-types.js";
import type { ProjectService } from "../projects/service.js";
import type { ModelSettings } from "../models/settings.js";
import type { RemoteModel } from "../models/remote.js";
import type { RunEstimate } from "../budget/estimate.js";
import type { createGraphService } from "../graph/service.js";
import type { SessionSummaries } from "../context/summary/service.js";
import type { FactCollector } from "../facts/collect.js";
import type { DecisionService } from "../decisions/service.js";
import type { createLinkService } from "../graph/links.js";
import type { LatexService } from "../latex/service.js";

type DispatcherDeps = {
  ready: Promise<unknown>;
  storageRoot: string;
  post: (message: Record<string, unknown>) => void;
  sendResponse: (requestId: string, result: unknown) => void;
  sendError: (requestId: string, error: unknown) => void;
  createProject: (
    request: Extract<RuntimeRequest, { type: "project.create" }>,
  ) => Promise<unknown>;
  projectService: ProjectService;
  graph: ReturnType<typeof createGraphService>;
  links: ReturnType<typeof createLinkService>;
  recoverProjectFiles: (id: string) => Promise<WordHubStore>;
  modelSettings: ModelSettings;
  providerAuth: (
    id: string,
  ) => Promise<{ configured: boolean; source?: string }>;
  reloadProviders: () => Promise<void>;
  testConnection: (
    request: Extract<RuntimeRequest, { type: "settings.testConnection" }>,
  ) => Promise<{
    ok: boolean;
    message: string;
    model?: string;
    latencyMs?: number;
  }>;
  fetchModels: (
    request: Extract<RuntimeRequest, { type: "settings.fetchModels" }>,
  ) => Promise<RemoteModel[]>;
  probeEndpoint: (
    request: Extract<RuntimeRequest, { type: "settings.probeEndpoint" }>,
  ) => Promise<CommandResults["settings.probeEndpoint"]>;
  detectContextWindow: (
    request: Extract<RuntimeRequest, { type: "settings.detectContextWindow" }>,
  ) => Promise<CommandResults["settings.detectContextWindow"]>;
  providerBalance: (
    request: Extract<RuntimeRequest, { type: "settings.providerBalance" }>,
  ) => Promise<CommandResults["settings.providerBalance"]>;
  resumePersistedApproval: (runId: string, approved: boolean) => Promise<void>;
  pendingApprovals: Map<string, PendingApproval>;
  runContexts: Map<string, RunContext>;
  active: Map<string, { abort(): void }>;
  appendRunEvent: AppendRunEvent;
  runLive: (request: Extract<RuntimeRequest, { type: "run" }>) => Promise<void>;
  estimate: (
    request: Extract<RuntimeRequest, { type: "run.estimate" }>,
  ) => Promise<RunEstimate>;
  decideChallenge: (
    request: Extract<RuntimeRequest, { type: "challenge.decide" }>,
  ) => Promise<void>;
  intakeAnswer: (
    request: Extract<RuntimeRequest, { type: "intake.answer" }>,
  ) => Promise<void>;
  intakeConfirm: (
    request: Extract<RuntimeRequest, { type: "intake.confirm" }>,
  ) => Promise<void>;
  resumeRun: (runId: string) => Promise<void>;
  latex: LatexService;
  summaries: SessionSummaries;
  facts: FactCollector;
  decisions: DecisionService;
};

function assertId(value: unknown, label: string): asserts value is string {
  if (typeof value !== "string" || !value.trim() || value.length > 200)
    throw new Error(`${label}无效`);
}

function assertIdList(
  value: unknown,
  label: string,
): asserts value is string[] {
  if (!Array.isArray(value) || !value.length) throw new Error(`${label}无效`);
  for (const item of value) assertId(item, label);
}

/** 渲染端的写入/撤销只允许落在受控文稿目录下的 Markdown 文件，不能借此改设定、代码或偏好等其他项目文件。 */
export function assertChapterPath(
  relativePath: string,
  directory = CHAPTER_DIRECTORY,
): void {
  const ok =
    directory === CHAPTER_DIRECTORY
      ? isEditableChapterPath(relativePath)
      : isEditableDocumentPath(relativePath, directory);
  if (!ok) {
    const prefix =
      directory === CHAPTER_DIRECTORY
        ? CHAPTER_PATH_PREFIX
        : `${normalizeChapterPath(directory).replace(/^\/+|\/+$/gu, "")}/`;
    throw new Error(`只能编辑 ${prefix} 下的 Markdown 章节：${relativePath}`);
  }
}

/** 给界面的元数据：不带原件哈希，封面只告诉有没有。 */
function toReferencePayload(meta: ReferenceMeta) {
  const { sha256: _sha, cover, schemaVersion: _version, ...rest } = meta;
  return { ...rest, hasCover: Boolean(cover) };
}

/** 读取文风示范文件及其内容哈希；不存在返回 undefined。 */
async function readStyleSamplesFile(
  folder: string,
): Promise<{ text: string; hash: ReturnType<typeof contentHash> } | undefined> {
  const data = await readFile(path.join(folder, STYLE_SAMPLES_FILE)).catch(
    (error: NodeJS.ErrnoException) => {
      if (error.code === "ENOENT") return undefined;
      throw error;
    },
  );
  return data
    ? { text: data.toString("utf8"), hash: contentHash(data) }
    : undefined;
}

export function createRequestHandler(deps: DispatcherDeps) {
  // 同一时间只监听当前打开项目的 chapters/ 目录。
  const chapterWatchers = new Map<string, () => void>();
  const {
    ready,
    storageRoot,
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
    fetchModels,
    probeEndpoint,
    detectContextWindow,
    providerBalance,
    providerAuth,
    reloadProviders,
    resumePersistedApproval,
    pendingApprovals,
    runContexts,
    active,
    appendRunEvent,
    runLive,
    estimate,
    decideChallenge,
    intakeAnswer,
    intakeConfirm,
    resumeRun,
    latex,
    summaries,
    facts,
    decisions,
  } = deps;
  const projectRecord = (projectId: string) => {
    const project = projectService
      .recent()
      .find((item) => item.id === projectId);
    if (!project) throw new Error("项目不存在");
    return project;
  };
  const chapterFolder = (projectId: string): string =>
    projectRecord(projectId).folderPath;
  const documentDirFor = async (projectId: string): Promise<string> => {
    const project = projectRecord(projectId);
    if (project.kind !== "academic") return CHAPTER_DIRECTORY;
    return (await loadAcademicConfig(project.folderPath)).manuscriptDir;
  };
  const documentDirForFolder = async (folderPath?: string): Promise<string> => {
    if (!folderPath) return CHAPTER_DIRECTORY;
    const kind = await modelSettings.projectKindFor(folderPath);
    if (kind !== "academic") return CHAPTER_DIRECTORY;
    return (await loadAcademicConfig(folderPath)).manuscriptDir;
  };
  const options = { storageRoot };
  async function handle(request: RuntimeRequest): Promise<void> {
    await ready;
    try {
      if (request.type === "init") {
        if (request.storageRoot && request.storageRoot !== options.storageRoot)
          throw new Error("存储目录不能在运行中切换");
        if (request.requestId) sendResponse(request.requestId, { ready: true });
        return;
      }
      if (request.type === "project.create") {
        sendResponse(request.requestId, await createProject(request));
        return;
      }
      if (request.type === "project.switch") {
        sendResponse(
          request.requestId,
          await projectService.switchTo(request.projectId),
        );
        return;
      }
      if (request.type === "project.manage") {
        sendResponse(request.requestId, {
          projects: await projectService.manage(request.change),
        });
        return;
      }
      if (request.type === "project.listRecent") {
        sendResponse(request.requestId, {
          projects: projectService.ordered(),
        });
        return;
      }
      if (request.type === "session.create") {
        sendResponse(request.requestId, {
          session: (await recoverProjectFiles(request.projectId)).createSession(
            {
              projectId: request.projectId,
              id: request.sessionId,
              title: request.title,
            },
          ),
        });
        return;
      }
      if (request.type === "session.list") {
        sendResponse(request.requestId, {
          sessions: (await recoverProjectFiles(request.projectId)).listSessions(
            request.projectId,
          ),
        });
        return;
      }
      if (request.type === "session.rename") {
        if (!request.projectId) throw new Error("重命名会话需要项目ID");
        (await recoverProjectFiles(request.projectId)).renameSession(
          request.sessionId,
          request.title,
        );
        sendResponse(request.requestId, { sessionId: request.sessionId });
        return;
      }
      if (
        request.type === "session.summary" ||
        request.type === "session.summary.rebuild" ||
        request.type === "session.summary.setEntry" ||
        request.type === "session.summary.source"
      ) {
        const { projectId, sessionId } = request;
        assertId(projectId, "项目ID");
        assertId(sessionId, "会话ID");
        if (request.type === "session.summary")
          sendResponse(
            request.requestId,
            await summaries.view(projectId, sessionId),
          );
        else if (request.type === "session.summary.rebuild")
          sendResponse(
            request.requestId,
            await summaries.rebuild(projectId, sessionId, request.mode),
          );
        else if (request.type === "session.summary.setEntry") {
          assertId(request.entryId, "条目编号");
          if (typeof request.active !== "boolean")
            throw new Error("条目状态必须是布尔值");
          sendResponse(
            request.requestId,
            await summaries.setEntry(
              projectId,
              sessionId,
              request.entryId,
              request.active,
            ),
          );
        } else {
          assertId(request.runId, "运行ID");
          sendResponse(
            request.requestId,
            await summaries.source(projectId, sessionId, request.runId),
          );
        }
        return;
      }
      if (request.type === "decision.list") {
        assertId(request.projectId, "项目ID");
        sendResponse(request.requestId, await decisions.list(request));
        return;
      }
      // 类别、状态与文字由服务校验。
      if (request.type === "decision.add") {
        assertId(request.projectId, "项目ID");
        assertId(request.sessionId, "会话ID");
        if (request.source !== undefined) {
          assertId(request.source?.runId, "运行ID");
          if (request.source.entryId !== undefined)
            assertId(request.source.entryId, "条目编号");
        }
        sendResponse(request.requestId, await decisions.add(request));
        return;
      }
      if (request.type === "decision.update") {
        assertId(request.projectId, "项目ID");
        assertId(request.sessionId, "会话ID");
        assertId(request.id, "决定编号");
        sendResponse(request.requestId, await decisions.update(request));
        return;
      }
      if (request.type === "chat.list") {
        const store = await recoverProjectFiles(request.projectId);
        const events = store.listEvents(request.projectId, request.sessionId);
        sendResponse(request.requestId, { events, items: projectChat(events) });
        return;
      }
      if (request.type === "attachment.extract") {
        sendResponse(
          request.requestId,
          await extractAttachmentText(request.folder, request.path),
        );
        return;
      }
      if (request.type === "chapter.list") {
        const folder = chapterFolder(request.projectId);
        const dir = await documentDirFor(request.projectId);
        sendResponse(request.requestId, {
          chapters: await listChapters(folder, dir),
        });
        return;
      }
      if (request.type === "chapter.read") {
        const folder = chapterFolder(request.projectId);
        const dir = await documentDirFor(request.projectId);
        sendResponse(
          request.requestId,
          await readChapter(folder, request.path, dir),
        );
        return;
      }
      if (request.type === "reference.list") {
        const references = await listReferences(request.folder);
        sendResponse(request.requestId, {
          references: references.map(toReferencePayload),
          collections: await listCollections(request.folder),
          similarGroups: (await findSimilarGroups(request.folder)).map(
            (group) => group.map((meta) => meta.id),
          ),
        });
        return;
      }
      if (request.type === "reference.update") {
        sendResponse(
          request.requestId,
          toReferencePayload(
            await updateReference(
              request.folder,
              request.referenceId,
              request.patch,
            ),
          ),
        );
        return;
      }
      if (request.type === "reference.collectionCreate") {
        sendResponse(
          request.requestId,
          await createCollection(request.folder, request.name),
        );
        return;
      }
      if (request.type === "reference.collectionRename") {
        sendResponse(
          request.requestId,
          await renameCollection(request.folder, request.id, request.name),
        );
        return;
      }
      if (request.type === "reference.collectionDelete") {
        await deleteCollection(request.folder, request.id);
        sendResponse(request.requestId, { deleted: true });
        return;
      }
      if (request.type === "reference.opened") {
        await recordOpened(
          request.folder,
          request.referenceId,
          request.chapterId,
        );
        sendResponse(request.requestId, { ok: true });
        return;
      }
      if (request.type === "reference.annotations") {
        sendResponse(request.requestId, {
          annotations: await listAnnotations(
            request.folder,
            request.referenceId,
          ),
        });
        return;
      }
      if (request.type === "reference.annotationAdd") {
        sendResponse(
          request.requestId,
          await addAnnotation(request.folder, {
            referenceId: request.referenceId,
            chapterId: request.chapterId,
            start: request.start,
            end: request.end,
            color: request.color,
            note: request.note,
          }),
        );
        return;
      }
      if (request.type === "reference.annotationUpdate") {
        sendResponse(
          request.requestId,
          await updateAnnotation(
            request.folder,
            request.referenceId,
            request.annotationId,
            { note: request.note, color: request.color },
          ),
        );
        return;
      }
      if (request.type === "reference.annotationDelete") {
        await deleteAnnotation(
          request.folder,
          request.referenceId,
          request.annotationId,
        );
        sendResponse(request.requestId, { deleted: true });
        return;
      }
      if (request.type === "reference.coverFile") {
        sendResponse(
          request.requestId,
          (await coverFile(request.folder, request.referenceId)) ?? null,
        );
        return;
      }
      if (request.type === "reference.import") {
        const imported: Array<{
          id: string;
          title: string;
          duplicate: boolean;
          similar: Array<{ id: string; title: string }>;
        }> = [];
        const failed: Array<{ name: string; error: string }> = [];
        for (const file of request.files)
          try {
            const result = await importReference(request.folder, file);
            imported.push({
              id: result.meta.id,
              title: result.meta.title,
              duplicate: result.duplicate,
              similar: result.similar.map((meta) => ({
                id: meta.id,
                title: meta.title,
              })),
            });
          } catch (error) {
            failed.push({
              name: path.basename(file),
              error: error instanceof Error ? error.message : String(error),
            });
          }
        sendResponse(request.requestId, { canceled: false, imported, failed });
        return;
      }
      if (request.type === "reference.read") {
        // 界面整章阅读不受 Agent 单次读取上限约束
        sendResponse(
          request.requestId,
          await readReferenceChapter(
            request.folder,
            request.referenceId,
            request.chapterId,
            {},
            { maxChars: 2_000_000 },
          ),
        );
        return;
      }
      if (request.type === "reference.search") {
        sendResponse(request.requestId, {
          hits: await searchReferences(request.folder, request.query, {
            referenceId: request.referenceId,
            limit: 100,
          }),
        });
        return;
      }
      if (request.type === "reference.delete") {
        await deleteReference(request.folder, request.referenceId);
        sendResponse(request.requestId, { deleted: true });
        return;
      }
      if (request.type === "reference.styleSamples") {
        const existing = await readStyleSamplesFile(request.folder);
        sendResponse(request.requestId, {
          samples: existing ? parseStyleSamples(existing.text) : [],
          limits: STYLE_SAMPLE_LIMITS,
        });
        return;
      }
      if (
        request.type === "reference.addStyleSample" ||
        request.type === "reference.removeStyleSample"
      ) {
        const existing = await readStyleSamplesFile(request.folder);
        let content: string;
        if (request.type === "reference.addStyleSample") {
          const quote = await quoteFromRange(
            request.folder,
            request.referenceId,
            request.chapterId,
            request.start,
            request.end,
          );
          content = addStyleSample(existing?.text, {
            source: "《" + quote.referenceTitle + "》" + quote.chapterTitle,
            anchor:
              request.referenceId +
              "/" +
              request.chapterId +
              "/" +
              request.start +
              "-" +
              request.end,
            text: quote.quote,
          });
        } else {
          if (!existing) throw new Error("还没有文风示范");
          content = removeStyleSample(existing.text, request.index);
        }
        const store = await recoverProjectFiles(request.projectId);
        await new ControlledFileWriter(
          store,
          request.projectId,
          request.folder,
          {
            allowBible: true,
          },
        ).writeText({
          relativePath: STYLE_SAMPLES_FILE,
          content,
          // 以读到的版本为基线：读完到写入之间文件被别处改过会被拒绝，不会覆盖
          expectedHash: existing ? existing.hash : null,
          sessionId: request.sessionId,
          author: { type: "user", id: "user" },
        });
        sendResponse(request.requestId, {
          count: parseStyleSamples(content).length,
        });
        return;
      }
      if (request.type === "agent.catalog") {
        const projectKind = await modelSettings.projectKindFor(
          request.projectPath,
        );
        const documentDir = await documentDirForFolder(request.projectPath);
        sendResponse(
          request.requestId,
          agentCatalogFor(projectKind, documentDir),
        );
        return;
      }
      if (request.type === "agent.get") {
        const builtinRoot = await modelSettings.agentRootFor(
          request.projectPath,
        );
        sendResponse(
          request.requestId,
          await readProjectAgentForm(
            request.projectPath,
            builtinRoot,
            request.name,
          ),
        );
        return;
      }
      if (request.type === "agent.save") {
        const projectKind = await modelSettings.projectKindFor(
          request.projectPath,
        );
        const documentDir = await documentDirForFolder(request.projectPath);
        const builtinRoot = await modelSettings.agentRootFor(
          request.projectPath,
        );
        const saved = await saveProjectAgent({
          projectPath: request.projectPath,
          builtinRoot,
          config: await modelSettings.config(request.projectPath),
          input: request.agent,
          mode: request.mode,
          projectKind,
          documentDir,
        });
        sendResponse(request.requestId, { name: saved.name });
        return;
      }
      if (request.type === "agent.delete") {
        const builtinRoot = await modelSettings.agentRootFor(
          request.projectPath,
        );
        await deleteProjectAgent(
          request.projectPath,
          builtinRoot,
          request.name,
        );
        sendResponse(request.requestId, { deleted: true });
        return;
      }
      if (request.type === "export.fonts") {
        sendResponse(request.requestId, {
          presets: PRESET_FONTS,
          installed: await listInstalledFonts(),
        });
        return;
      }
      if (request.type === "export.run") {
        const {
          type: _type,
          requestId: _requestId,
          projectId,
          ...exportRequest
        } = request;
        const directory =
          exportRequest.directory ??
          (projectId
            ? await documentDirFor(projectId)
            : await documentDirForFolder(exportRequest.folder));
        sendResponse(
          request.requestId,
          await exportChapters({ ...exportRequest, directory }),
        );
        return;
      }
      if (request.type === "chapter.write") {
        const dir = await documentDirFor(request.projectId);
        assertChapterPath(request.path, dir);
        const store = await recoverProjectFiles(request.projectId);
        const result = await new ControlledFileWriter(
          store,
          request.projectId,
          request.folderPath,
        ).writeText({
          relativePath: request.path,
          content: request.content,
          expectedHash: request.expectedHash,
          sessionId: request.sessionId,
          author: { type: "user", id: "user" },
        });
        sendResponse(request.requestId, result);
        return;
      }
      if (request.type === "chapter.undo") {
        const dir = await documentDirFor(request.projectId);
        assertChapterPath(request.path, dir);
        const store = await recoverProjectFiles(request.projectId);
        const result = await new ControlledFileWriter(
          store,
          request.projectId,
          request.folderPath,
        ).undo({
          artifactId: `file:${normalizeChapterPath(request.path)}`,
          relativePath: request.path,
          sessionId: request.sessionId,
          author: { type: "user", id: "user" },
        });
        sendResponse(request.requestId, result);
        return;
      }
      if (request.type === "chapter.revisions") {
        const store = await recoverProjectFiles(request.projectId);
        sendResponse(request.requestId, {
          revisions: store
            .listRevisions(
              request.projectId,
              `file:${request.path.replaceAll("\\", "/")}`,
            )
            .slice(-12)
            .reverse(),
        });
        return;
      }
      if (request.type === "chapter.watch") {
        const folder = chapterFolder(request.projectId);
        const dir = await documentDirFor(request.projectId);
        for (const stop of chapterWatchers.values()) stop();
        chapterWatchers.clear();
        chapterWatchers.set(
          request.projectId,
          watchChapters(
            folder,
            (chapters) =>
              post({
                type: "chapters.changed",
                projectId: request.projectId,
                chapters,
              }),
            800,
            dir,
          ),
        );
        sendResponse(request.requestId, { watching: true });
        return;
      }
      if (request.type === "project.prefs.get") {
        sendResponse(
          request.requestId,
          await loadProjectPrefs(chapterFolder(request.projectId)),
        );
        return;
      }
      if (request.type === "project.prefs.set") {
        for (const value of [
          request.autoReviewOnFinalize,
          request.autoSessionSummary,
        ])
          if (value !== undefined && typeof value !== "boolean")
            throw new Error("项目偏好的开关必须是布尔值");
        sendResponse(
          request.requestId,
          await saveProjectPrefs(chapterFolder(request.projectId), {
            ...(request.runBudgetUsd === undefined
              ? {}
              : { runBudgetUsd: request.runBudgetUsd }),
            ...(request.autoReviewOnFinalize === undefined
              ? {}
              : { autoReviewOnFinalize: request.autoReviewOnFinalize }),
            ...(request.autoSessionSummary === undefined
              ? {}
              : { autoSessionSummary: request.autoSessionSummary }),
          }),
        );
        return;
      }
      if (request.type === "fact.list") {
        const store = await recoverProjectFiles(request.projectId);
        const events = store.listEvents(request.projectId);
        sendResponse(request.requestId, {
          facts: projectFacts(events),
          summaries: projectSummaries(events),
          finalized: [...projectFinalized(events)],
          aliases: projectAliases(events),
          knowledge: projectKnowledge(events),
        });
        return;
      }
      if (request.type === "graph.interview") {
        const { type: _t, requestId: _r, ...input } = request;
        sendResponse(request.requestId, await graph.interview(input));
        return;
      }
      if (request.type === "graph.simulateEstimate") {
        const { type: _t, requestId: _r, ...input } = request;
        sendResponse(request.requestId, await graph.simulateEstimate(input));
        return;
      }
      if (request.type === "graph.simulateStep") {
        const { type: _t, requestId: _r, ...input } = request;
        sendResponse(request.requestId, await graph.simulateStep(input));
        return;
      }
      if (request.type === "graph.simulateReport") {
        const { type: _t, requestId: _r, ...input } = request;
        sendResponse(request.requestId, await graph.simulateReport(input));
        return;
      }
      if (request.type === "graph.simulateSave") {
        const { type: _t, requestId: _r, ...input } = request;
        sendResponse(request.requestId, await graph.simulateSave(input));
        return;
      }
      if (request.type === "graph.aliasLink") {
        const { type: _t, requestId: _r, ...input } = request;
        sendResponse(request.requestId, await links.aliasLink(input));
        return;
      }
      if (request.type === "graph.aliasUnlink") {
        const { type: _t, requestId: _r, ...input } = request;
        sendResponse(request.requestId, await links.aliasUnlink(input));
        return;
      }
      if (request.type === "graph.knowledgeSet") {
        const { type: _t, requestId: _r, ...input } = request;
        sendResponse(request.requestId, await links.knowledgeSet(input));
        return;
      }
      if (request.type === "graph.knowledgeClear") {
        const { type: _t, requestId: _r, ...input } = request;
        sendResponse(request.requestId, await links.knowledgeClear(input));
        return;
      }
      if (request.type === "graph.interviewSave") {
        const { type: _t, requestId: _r, ...input } = request;
        sendResponse(request.requestId, await graph.interviewSave(input));
        return;
      }
      if (request.type === "fact.decide") {
        assertId(request.projectId, "项目ID");
        assertIdList(request.factIds, "事实编号");
        if (request.decision !== "confirm" && request.decision !== "reject")
          throw new Error("决定只能是确认或驳回");
        const store = await recoverProjectFiles(request.projectId);
        const events = store.listEvents(request.projectId);
        const known = new Set(projectFacts(events).map(({ id }) => id));
        const origins = new Map(
          events
            .filter(({ type }) => type === "fact.proposed")
            .map((event) => [event.payload.factId, event]),
        );
        const status =
          request.decision === "confirm" ? "confirmed" : "rejected";
        const decided = store.appendEvents(
          [...new Set(request.factIds)].map((factId) => {
            const origin = origins.get(factId);
            if (!origin || !known.has(factId)) throw new Error("事实不存在");
            return {
              schemaVersion: 1,
              projectId: request.projectId,
              sessionId: origin.sessionId,
              runId: origin.runId,
              type: `fact.${status}`,
              actor: { type: "user", id: "user" },
              occurredAt: timestamp(),
              visibility: "room",
              payload: { factId },
            };
          }),
        );
        // 界面收到就整表刷新，一批只推送一次
        post({
          type: `fact.${status}`,
          runId: decided[0]?.runId,
          sessionId: decided[0]?.sessionId,
          factIds: decided.map(({ payload }) => payload.factId),
        });
        sendResponse(request.requestId, { status });
        return;
      }
      if (request.type === "facts.collection") {
        assertId(request.projectId, "项目ID");
        sendResponse(request.requestId, await facts.view(request.projectId));
        return;
      }
      if (request.type === "facts.collect") {
        assertId(request.projectId, "项目ID");
        if (request.chapters !== undefined)
          assertIdList(request.chapters, "章节");
        sendResponse(
          request.requestId,
          await facts.collect(
            request.projectId,
            request.chapters,
            request.mode,
          ),
        );
        return;
      }
      if (request.type === "facts.collect.stop") {
        assertId(request.projectId, "项目ID");
        sendResponse(request.requestId, await facts.stop(request.projectId));
        return;
      }
      if (request.type === "settings.models") {
        const view = await modelSettings.view(request.projectPath);
        const providers = await Promise.all(
          view.providers.map(async (provider) => ({
            ...provider,
            auth: await providerAuth(provider.id),
          })),
        );
        sendResponse(request.requestId, { ...view, providers });
        return;
      }
      if (request.type === "settings.providers") {
        const providers = await modelSettings.providerList(request.projectPath);
        sendResponse(request.requestId, {
          presets: await modelSettings.presets(),
          providers: await Promise.all(
            providers.map(async (provider) => ({
              ...provider,
              auth: await providerAuth(provider.id),
            })),
          ),
        });
        return;
      }
      if (request.type === "settings.addProvider") {
        if (request.preset) await modelSettings.addPreset(request.preset);
        else if (request.custom)
          await modelSettings.addCustom(request.custom, request.replace);
        else throw new Error("需要选择预设或填写自定义Provider");
        await reloadProviders();
        sendResponse(request.requestId, { saved: true });
        return;
      }
      if (request.type === "settings.updateProvider") {
        await modelSettings.updateProvider(
          {
            id: request.id,
            baseUrl: request.baseUrl,
            extraModels: request.extraModels,
            visibleModels: request.visibleModels,
            pinnedModels: request.pinnedModels,
          },
          request.projectPath,
        );
        await reloadProviders();
        sendResponse(request.requestId, { saved: true });
        return;
      }
      if (request.type === "settings.removeProvider") {
        await modelSettings.removeProvider(request.id, request.projectPath);
        await reloadProviders();
        sendResponse(request.requestId, { saved: true });
        return;
      }
      if (request.type === "settings.setProviderEnabled") {
        await modelSettings.setEnabled(
          request.id,
          request.enabled,
          request.projectPath,
        );
        await reloadProviders();
        sendResponse(request.requestId, { saved: true });
        return;
      }
      if (request.type === "latex.engineStatus") {
        sendResponse(request.requestId, await latex.engineStatus());
        return;
      }
      if (request.type === "latex.installEngine") {
        sendResponse(request.requestId, await latex.installEngine());
        return;
      }
      if (request.type === "latex.cancelInstall") {
        sendResponse(request.requestId, latex.cancelInstall());
        return;
      }
      if (request.type === "latex.clearCache") {
        sendResponse(request.requestId, await latex.clearCache());
        return;
      }
      if (request.type === "latex.files") {
        sendResponse(request.requestId, await latex.files(request.projectId));
        return;
      }
      if (request.type === "latex.readPdf") {
        sendResponse(request.requestId, await latex.readPdf(request.projectId));
        return;
      }
      if (request.type === "latex.syncSourceToPdf") {
        sendResponse(
          request.requestId,
          await latex.syncSourceToPdf({
            projectId: request.projectId,
            mainFile: request.mainFile,
            relativePath: request.relativePath,
            line: request.line,
            column: request.column,
          }),
        );
        return;
      }
      if (request.type === "latex.syncPdfToSource") {
        sendResponse(
          request.requestId,
          await latex.syncPdfToSource({
            projectId: request.projectId,
            mainFile: request.mainFile,
            page: request.page,
            x: request.x,
            y: request.y,
          }),
        );
        return;
      }
      if (request.type === "latex.readFile") {
        sendResponse(
          request.requestId,
          await latex.readFile(request.projectId, request.path),
        );
        return;
      }
      if (request.type === "latex.writeFile") {
        sendResponse(request.requestId, await latex.writeFile(request));
        return;
      }
      if (request.type === "latex.setMainFile") {
        sendResponse(
          request.requestId,
          await latex.setMainFile(request.projectId, request.mainFile),
        );
        return;
      }
      if (request.type === "latex.trustStatus") {
        sendResponse(
          request.requestId,
          await latex.trustStatus(request.projectId),
        );
        return;
      }
      if (request.type === "latex.setTrust") {
        sendResponse(
          request.requestId,
          await latex.setTrust(request.projectId, request.trusted),
        );
        return;
      }
      if (request.type === "latex.compile") {
        sendResponse(
          request.requestId,
          await latex.compile({
            projectId: request.projectId,
            mainFile: request.mainFile,
            onlyCached: request.onlyCached,
            drafts: request.drafts,
            chapter: request.chapter,
            tectonicOverride: request.tectonicOverride,
          }),
        );
        return;
      }
      if (request.type === "latex.abort") {
        sendResponse(
          request.requestId,
          latex.abort(request.projectId, request.draftOnly),
        );
        return;
      }
      if (request.type === "academic.getConfig") {
        const project = projectRecord(request.projectId);
        sendResponse(
          request.requestId,
          await loadAcademicConfig(project.folderPath),
        );
        return;
      }
      if (request.type === "academic.setConfig") {
        const project = projectRecord(request.projectId);
        if (project.kind !== "academic")
          throw new Error("只有学术项目可以修改学术配置");
        const previous = await loadAcademicConfig(project.folderPath);
        const updated = await saveAcademicConfig(
          project.folderPath,
          request.patch,
        );
        if (previous.manuscriptDir !== updated.manuscriptDir) {
          const existingWatcher = chapterWatchers.get(request.projectId);
          if (existingWatcher) {
            existingWatcher();
            chapterWatchers.set(
              request.projectId,
              watchChapters(
                project.folderPath,
                (chapters) =>
                  post({
                    type: "chapters.changed",
                    projectId: request.projectId,
                    chapters,
                  }),
                800,
                updated.manuscriptDir,
              ),
            );
          }
          post({
            type: "chapters.changed",
            projectId: request.projectId,
            chapters: await listChapters(
              project.folderPath,
              updated.manuscriptDir,
            ),
          });
        }
        sendResponse(request.requestId, updated);
        return;
      }
      if (request.type === "academic.addMount") {
        const project = projectRecord(request.projectId);
        if (project.kind !== "academic")
          throw new Error("只有学术项目可以挂载只读目录");
        const resolvedMountPath = path.resolve(request.folderPath);
        const mountStat = await stat(resolvedMountPath).catch(() => undefined);
        if (!mountStat?.isDirectory())
          throw new Error("只能挂载已存在的文件夹");
        const norm = (value: string) =>
          process.platform === "win32" ? value.toLowerCase() : value;
        const mountReal = await realpath(resolvedMountPath);
        const projectReal = await realpath(project.folderPath).catch(() =>
          path.resolve(project.folderPath),
        );
        if (
          norm(resolvedMountPath) === norm(path.resolve(project.folderPath)) ||
          norm(mountReal) === norm(projectReal)
        )
          throw new Error("该项目目录已直接打开，无需重复挂载");
        const current = await loadAcademicConfig(project.folderPath);
        const existing = current.mounts.find(
          (item) => norm(path.resolve(item.path)) === norm(resolvedMountPath),
        );
        if (existing) {
          sendResponse(request.requestId, { config: current, mount: existing });
          return;
        }
        const rawLabel =
          request.label?.trim() ||
          path.basename(resolvedMountPath) ||
          "外部目录";
        const label = rawLabel.slice(0, 80);
        const id = createMountId(
          label,
          new Set(current.mounts.map((item) => item.id)),
        );
        const mount: AcademicMount = {
          id,
          label,
          path: resolvedMountPath,
          readonly: true,
        };
        const updated = await saveAcademicConfig(project.folderPath, {
          mounts: [...current.mounts, mount],
        });
        sendResponse(request.requestId, { config: updated, mount });
        return;
      }
      if (request.type === "academic.removeMount") {
        const project = projectRecord(request.projectId);
        if (project.kind !== "academic")
          throw new Error("只有学术项目可以管理挂载目录");
        const current = await loadAcademicConfig(project.folderPath);
        const updated = await saveAcademicConfig(project.folderPath, {
          mounts: current.mounts.filter((item) => item.id !== request.mountId),
        });
        sendResponse(request.requestId, updated);
        return;
      }
      if (request.type === "academic.workspaceTree") {
        const project = projectRecord(request.projectId);
        if (project.kind !== "academic")
          throw new Error("只有学术项目支持工作区浏览");
        const config = await loadAcademicConfig(project.folderPath);
        sendResponse(
          request.requestId,
          await listWorkspaceTree(project.folderPath, config.mounts, {
            root: request.root,
            path: request.path,
            maxDepth: request.maxDepth,
            maxEntries: request.maxEntries,
            includeIgnored: request.includeIgnored,
          }),
        );
        return;
      }
      if (request.type === "academic.workspaceSearch") {
        const project = projectRecord(request.projectId);
        if (project.kind !== "academic")
          throw new Error("只有学术项目支持工作区检索");
        const config = await loadAcademicConfig(project.folderPath);
        sendResponse(
          request.requestId,
          await searchWorkspace(project.folderPath, config.mounts, {
            query: request.query,
            root: request.root,
            path: request.path,
            glob: request.glob,
            caseSensitive: request.caseSensitive,
            maxResults: request.maxResults,
            includeIgnored: request.includeIgnored,
          }),
        );
        return;
      }
      if (request.type === "academic.workspaceRead") {
        const project = projectRecord(request.projectId);
        if (project.kind !== "academic")
          throw new Error("只有学术项目支持只读查看工作区文件");
        const config = await loadAcademicConfig(project.folderPath);
        sendResponse(
          request.requestId,
          await readWorkspaceFile(project.folderPath, config.mounts, {
            path: request.path,
            root: request.root,
            startLine: request.startLine,
            endLine: request.endLine,
          }),
        );
        return;
      }
      if (request.type === "academic.setTemplate") {
        const project = projectRecord(request.projectId);
        if (project.kind !== "academic")
          throw new Error("只有学术项目可以配置 Word 模板");
        const inspection = await inspectDocxTemplate(request.templatePath);
        const config = await saveAcademicConfig(project.folderPath, {
          templatePath: inspection.templatePath,
        });
        sendResponse(request.requestId, { config, inspection });
        return;
      }
      if (request.type === "academic.clearTemplate") {
        const project = projectRecord(request.projectId);
        if (project.kind !== "academic")
          throw new Error("只有学术项目可以清除 Word 模板");
        const config = await saveAcademicConfig(project.folderPath, {
          templatePath: null,
        });
        sendResponse(request.requestId, config);
        return;
      }
      if (request.type === "academic.inspectTemplate") {
        const project = projectRecord(request.projectId);
        if (project.kind !== "academic")
          throw new Error("只有学术项目支持解析 Word 模板");
        const config = await loadAcademicConfig(project.folderPath);
        if (!config.templatePath) {
          sendResponse(request.requestId, { configured: false });
          return;
        }
        try {
          const inspection = await inspectDocxTemplate(config.templatePath);
          sendResponse(request.requestId, {
            configured: true,
            templatePath: config.templatePath,
            inspection,
          });
        } catch (error) {
          sendResponse(request.requestId, {
            configured: true,
            templatePath: config.templatePath,
            error: error instanceof Error ? error.message : String(error),
          });
        }
        return;
      }
      if (request.type === "academic.exportTemplateDocx") {
        const project = projectRecord(request.projectId);
        if (project.kind !== "academic")
          throw new Error("只有学术项目支持按 Word 模板导出");
        const config = await loadAcademicConfig(project.folderPath);
        if (!config.templatePath) {
          throw new Error(
            "尚未绑定 Word（.docx）模板，请先在工作区面板选择模板",
          );
        }
        const exported = await exportAcademicTemplateDocx({
          folder: project.folderPath,
          directory: config.manuscriptDir,
          templatePath: config.templatePath,
          scope: request.scope,
          chapterPath: request.chapterPath,
          outPath: request.outPath,
        });
        sendResponse(request.requestId, {
          canceled: false,
          outPath: exported.outPath,
          templatePath: exported.templatePath,
          bytes: exported.bytes,
          chapters: exported.chapters,
          matchedCount: exported.matchedCount,
          appendedCount: exported.appendedCount,
          preservedHeaders: exported.preservedHeaders,
          preservedFooters: exported.preservedFooters,
          tocMarkedDirty: exported.tocMarkedDirty,
        });
        return;
      }
      if (request.type === "settings.fetchModels") {
        sendResponse(request.requestId, {
          models: await fetchModels(request),
        });
        return;
      }
      if (request.type === "settings.probeEndpoint") {
        sendResponse(request.requestId, await probeEndpoint(request));
        return;
      }
      if (request.type === "settings.detectContextWindow") {
        sendResponse(request.requestId, await detectContextWindow(request));
        return;
      }
      if (request.type === "settings.setModelContext") {
        await modelSettings.setModelContext({
          provider: request.provider,
          model: request.model,
          contextWindow: request.contextWindow,
          source: request.source,
        });
        await reloadProviders();
        sendResponse(request.requestId, { saved: true });
        return;
      }
      if (request.type === "settings.providerBalance") {
        sendResponse(request.requestId, await providerBalance(request));
        return;
      }
      if (request.type === "settings.testConnection") {
        sendResponse(request.requestId, await testConnection(request));
        return;
      }
      if (request.type === "run.estimate") {
        sendResponse(request.requestId, await estimate(request));
        return;
      }
      if (request.type === "challenge.decide") {
        await decideChallenge(request);
        sendResponse(request.requestId, {
          workflowId: request.workflowId,
          threadId: request.threadId,
          decision: request.decision,
        });
        return;
      }
      if (request.type === "intake.answer") {
        await intakeAnswer(request);
        sendResponse(request.requestId, {
          intakeId: request.intakeId,
          questionId: request.questionId,
        });
        return;
      }
      if (request.type === "intake.confirm") {
        await intakeConfirm(request);
        sendResponse(request.requestId, {
          intakeId: request.intakeId,
          confirmed: true,
        });
        return;
      }
      if (request.type === "run.resume") {
        await resumeRun(request.runId);
        sendResponse(request.requestId, {
          runId: request.runId,
          resumed: true,
        });
        return;
      }
      if (request.type === "settings.setAgentModel") {
        await modelSettings.set(
          request.agentId,
          request.model,
          request.projectPath,
        );
        sendResponse(request.requestId, { saved: true });
        return;
      }
      if (request.type === "settings.resetAgentModel") {
        await modelSettings.resetAgentModel(
          request.agentId,
          request.projectPath,
        );
        sendResponse(request.requestId, { reset: true });
        return;
      }
      if (request.type === "file.write") {
        const store = await recoverProjectFiles(request.projectId);
        const result = await new ControlledFileWriter(
          store,
          request.projectId,
          request.folderPath,
        ).writeText(request);
        sendResponse(request.requestId, result);
        return;
      }
      if (request.type === "file.undo") {
        const store = await recoverProjectFiles(request.projectId);
        const result = await new ControlledFileWriter(
          store,
          request.projectId,
          request.folderPath,
        ).undo(request);
        sendResponse(request.requestId, result);
        return;
      }
      if (request.type === "run.approve") {
        const pending = pendingApprovals.get(request.runId);
        if (!pending) {
          await resumePersistedApproval(request.runId, request.approved);
          sendResponse(request.requestId, {
            runId: request.runId,
            approved: request.approved,
          });
          return;
        }
        pending.resolve(request.approved);
        sendResponse(request.requestId, {
          runId: request.runId,
          approved: request.approved,
        });
        return;
      }
    } catch (error) {
      if ("requestId" in request && request.requestId) {
        sendError(request.requestId, error);
      } else {
        const failedRunId = "runId" in request ? request.runId : undefined;
        const context = failedRunId ? runContexts.get(failedRunId) : undefined;
        if (context?.cancelled) return;
        if (context && failedRunId && !context.finished) {
          const message =
            error instanceof Error ? error.message : String(error);
          context.store.finishRun(failedRunId, "failed", message);
          appendRunEvent(
            context.store,
            context.request,
            "run.error",
            { type: "system", id: "worker" },
            { error: message },
          );
          context.finished = true;
          runContexts.delete(failedRunId);
        } else {
          post({
            type: "error",
            runId: failedRunId,
            ok: false,
            error: error instanceof Error ? error.message : String(error),
          });
        }
      }
      return;
    }
    if (request.type === "abort") {
      const context = runContexts.get(request.runId);
      if (context && !context.finished) {
        context.cancelled = true;
        context.store.finishRun(request.runId, "cancelled");
        appendRunEvent(
          context.store,
          context.request,
          "run.aborted",
          { type: "system", id: "worker" },
          { ok: true },
        );
        context.finished = true;
        pendingApprovals.get(request.runId)?.resolve(false);
        pendingApprovals.delete(request.runId);
        runContexts.delete(request.runId);
      }
      active.get(request.runId)?.abort();
      return;
    }
    if (request.type !== "run") return;
    post({
      type: "run.started",
      runId: request.runId,
      mode: request.mode ?? "live",
      projectPath: request.projectPath,
    });
    void runLive(request).catch((error: unknown) => {
      active.delete(request.runId);
      const context = runContexts.get(request.runId);
      if (context?.cancelled) return;
      const message = error instanceof Error ? error.message : String(error);
      if (context && !context.finished) {
        context.store.finishRun(request.runId, "failed", message);
        appendRunEvent(
          context.store,
          context.request,
          "run.error",
          { type: "system", id: "worker" },
          { error: message },
        );
        context.finished = true;
        runContexts.delete(request.runId);
      } else {
        post({
          type: "error",
          runId: request.runId,
          ok: false,
          error: message,
        });
      }
    });
  }

  return handle;
}
