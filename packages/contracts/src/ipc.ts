import type { SessionSummaryState, SessionTurnSource } from "./session-summary.js";
import type { DecisionKind, ProjectDecision } from "./decisions.js";
import type { AliasLink } from "./aliases.js";
import type { ChatAttachment, ChatAttachmentKind } from "./attachments.js";
import type { ChapterSummary, FactCollection, NovelFact } from "./facts.js";
import type { KnowledgeEntry } from "./knowledge.js";
import type { ProjectKind } from "./projects.js";
import type { AppUpdatePrefsPatch, AppUpdateState } from "./update.js";
import type { AcademicScenario, AcademicWorkflowId } from "@wordhub/academic";
import type { NovelExportFormat, NovelWorkflowId } from "@wordhub/novel";
export type WorkflowId = NovelWorkflowId | AcademicWorkflowId;
export type WorkspaceCommand =
  | "workspace.getSnapshot"
  | "workspace.chooseFolder"
  | "project.listRecent"
  | "project.manage"
  | "project.switch"
  | "session.list"
  | "session.create"
  | "session.rename"
  | "session.summary"
  | "session.summary.rebuild"
  | "session.summary.setEntry"
  | "session.summary.source"
  | "decision.list"
  | "decision.add"
  | "decision.update"
  | "chat.list"
  | "chat.saveAttachment"
  | "chat.readAttachment"
  | "chat.removeAttachment"
  | "chapter.list"
  | "chapter.read"
  | "chapter.write"
  | "chapter.undo"
  | "chapter.revisions"
  | "export.fonts"
  | "agent.catalog"
  | "agent.get"
  | "agent.save"
  | "agent.delete"
  | "export.run"
  | "reference.list"
  | "reference.import"
  | "reference.read"
  | "reference.search"
  | "reference.delete"
  | "reference.styleSamples"
  | "reference.addStyleSample"
  | "reference.removeStyleSample"
  | "reference.update"
  | "reference.collectionCreate"
  | "reference.collectionRename"
  | "reference.collectionDelete"
  | "reference.opened"
  | "reference.annotations"
  | "reference.annotationAdd"
  | "reference.annotationUpdate"
  | "reference.annotationDelete"
  | "reference.cover"
  | "chapter.watch"
  | "fact.list"
  | "fact.decide"
  | "facts.collection"
  | "facts.collect"
  | "facts.collect.stop"
  | "graph.interview"
  | "graph.interviewSave"
  | "graph.aliasLink"
  | "graph.aliasUnlink"
  | "graph.knowledgeSet"
  | "graph.knowledgeClear"
  | "graph.simulateEstimate"
  | "graph.simulateStep"
  | "graph.simulateReport"
  | "graph.simulateSave"
  | "project.prefs.get"
  | "project.prefs.set"
  | "run.start"
  | "run.estimate"
  | "run.abort"
  | "run.resume"
  | "run.approve"
  | "challenge.decide"
  | "intake.answer"
  | "intake.confirm"
  | "run.restartWorker"
  | "settings.credentialStatus"
  | "settings.setCredential"
  | "settings.deleteCredential"
  | "settings.providers"
  | "settings.addProvider"
  | "settings.updateProvider"
  | "settings.removeProvider"
  | "settings.models"
  | "settings.setAgentModel"
  | "settings.resetAgentModel"
  | "settings.testConnection"
  | "settings.setProviderEnabled"
  | "settings.fetchModels"
  | "settings.probeEndpoint"
  | "settings.detectContextWindow"
  | "settings.setModelContext"
  | "settings.providerBalance"
  | "settings.scanCcSwitch"
  | "settings.ccSwitchModels"
  | "settings.importCcSwitch"
  | "latex.engineStatus"
  | "latex.installEngine"
  | "latex.cancelInstall"
  | "latex.clearCache"
  | "latex.files"
  | "latex.readFile"
  | "latex.writeFile"
  | "latex.setMainFile"
  | "latex.trustStatus"
  | "latex.setTrust"
  | "latex.compile"
  | "latex.readPdf"
  | "latex.exportPdf"
  | "latex.syncSourceToPdf"
  | "latex.syncPdfToSource"
  | "latex.abort"
  | "academic.getConfig"
  | "academic.setConfig"
  | "academic.chooseMount"
  | "academic.removeMount"
  | "academic.workspaceTree"
  | "academic.workspaceSearch"
  | "academic.workspaceRead"
  | "academic.chooseTemplate"
  | "academic.clearTemplate"
  | "academic.inspectTemplate"
  | "academic.exportTemplateDocx"
  | "app.setTheme"
  | "app.setLocale"
  | "app.updateState"
  | "app.checkForUpdates"
  | "app.downloadUpdate"
  | "app.cancelUpdateDownload"
  | "app.installUpdate"
  | "app.setUpdatePrefs"
  | "app.openReleasePage";

export interface SimulationBasePayload {
  projectId: string;
  /** 起点章节的相对路径 */
  chapter: string;
  premise?: string;
  participants: string[];
}
export interface SimulationEntryPayload {
  round: number;
  name: string;
  action: string;
  intent?: string;
}

export type ProviderReasoningLevel =
  | "off"
  | "minimal"
  | "low"
  | "medium"
  | "high"
  | "xhigh"
  | "max";

/** 上下文长度的来源：用户填写 / 服务商接口 / Pi 目录 / 探测请求 / 都没有时的默认值。 */
export type ContextWindowSourcePayload = "user" | "remote" | "catalog" | "probe" | "default";

export interface ProviderModelInputPayload {
  id: string;
  label?: string;
  contextWindow?: number;
  /** 填了 contextWindow 却省略来源时视为用户填写。 */
  contextWindowSource?: ContextWindowSourcePayload;
  maxOutputTokens?: number;
  reasoning?: boolean;
  /** 是否支持图片输入；省略时沿用 Pi 目录同名模型的能力。 */
  supportsImages?: boolean;
  reasoningLevels?: ProviderReasoningLevel[];
  inputUsdPerMillion?: number;
  outputUsdPerMillion?: number;
  cacheReadUsdPerMillion?: number;
}

export interface ProviderModelEntryPayload {
  id: string;
  label: string;
  contextWindow: number;
  contextWindowSource?: ContextWindowSourcePayload;
  maxOutputTokens?: number;
  supportedReasoning?: string[];
  supportsReasoning: boolean;
  /** true=支持图片输入，false=仅文本，undefined=自定义模型能力未知。 */
  supportsImages?: boolean;
  pricing: {
    inputUsdPerMillion: number;
    outputUsdPerMillion: number;
    cacheReadUsdPerMillion: number;
  };
  pricingSource?: "user" | "catalog" | "unknown";
  visible?: boolean;
  pinned?: boolean;
  isExtra?: boolean;
}

export type CustomProviderApiPayload = "openai-completions" | "openai-responses" | "anthropic-messages";

/** 服务商从哪里导入；重新导入同一来源时据此更新，而不是新建一份。 */
export interface ProviderOriginPayload {
  source: "cc-switch";
  /** 来源内的稳定标识：`<app_type>:<id>` */
  key: string;
}

/** 接口协议探测结果：ok=可用；unsupported=接口不存在；failed=接口存在但本次请求失败（如密钥、额度、限流）。 */
export interface EndpointProbePayload {
  api: CustomProviderApiPayload;
  status: "ok" | "unsupported" | "failed";
  message?: string;
  latencyMs?: number;
}

/** CC Switch 里的一个可导入配置。密钥只以末四位出现，明文不离开主进程与后台进程。 */
export interface CcSwitchCandidatePayload {
  key: string;
  /** CC Switch 中的应用：claude / claude-desktop / codex / dsh 等 */
  app: string;
  name: string;
  baseUrl: string;
  api: CustomProviderApiPayload;
  /** 配置里写明的模型，可能为空 */
  models: string[];
  keyTail: string;
  /** CC Switch 中当前启用的配置 */
  current: boolean;
  /** 非本机的 http:// 地址，密钥会明文传输 */
  insecure: boolean;
  /** 已导入时对应的 WordHub 服务商 ID */
  importedAs?: string;
}

/** 自建 Agent 表单（与 runtime 的 AgentFormInput 同形） */
export interface AgentFormPayload {
  name: string;
  displayName: string;
  description: string;
  prompt: string;
  model: { provider: string; id: string; reasoning: string };
  tools: string[];
  write: "none" | "propose" | "write";
  writeScopes: string[];
  readScopes: string[];
  confirmBeforeWrite: boolean;
  maxTurns: number;
  avatar?: { glyph?: string; color?: string };
}

export type AnnotationColor = "yellow" | "green" | "blue" | "pink";
export type ReferenceKindPayload = "novel" | "paper" | "report" | "material" | "other";
export type ReadingStatusPayload = "unread" | "reading" | "finished";

export interface CollectionPayload {
  id: string;
  name: string;
  createdAt: string;
}

export interface AnnotationPayload {
  id: string;
  chapterId: string;
  start: number;
  end: number;
  quote: string;
  color: AnnotationColor;
  note?: string;
  createdAt: string;
  updatedAt: string;
}

/** null 表示清除该字段，不出现表示不改 */
export interface ReferencePatchPayload {
  title?: string;
  author?: string | null;
  kind?: ReferenceKindPayload;
  year?: number | null;
  publisher?: string | null;
  doi?: string | null;
  isbn?: string | null;
  note?: string | null;
  tags?: string[];
  favorite?: boolean;
  status?: ReadingStatusPayload;
  collectionIds?: string[];
}

export interface ReferenceMetaPayload {
  kind: ReferenceKindPayload;
  year?: number;
  publisher?: string;
  doi?: string;
  isbn?: string;
  note?: string;
  tags: string[];
  favorite: boolean;
  status: ReadingStatusPayload;
  collectionIds: string[];
  lastOpenedAt?: string;
  progress?: { chapterId: string };
  hasCover: boolean;
  id: string;
  title: string;
  author?: string;
  format: "txt" | "md" | "epub" | "docx" | "pdf";
  originalName: string;
  importedAt: string;
  totalChars: number;
  chapters: Array<{ id: string; index: number; title: string; chars: number }>;
}

export interface ReferenceHitPayload {
  referenceId: string;
  referenceTitle: string;
  chapterId: string;
  chapterTitle: string;
  offset: number;
  snippet: string;
}

export interface WorkspaceSnapshot {
  projectId?: string;
  projectKind?: ProjectKind;
  projectName: string;
  linkedFolder: string | null;
  activeSessionId?: string;
  worker: "offline" | "starting" | "ready" | "busy" | "stopped" | "crashed";
}

export interface ChapterInfo {
  /** 相对项目根目录，统一用 `/` */
  path: string;
  name: string;
  number?: number;
  size: number;
  mtimeMs: number;
}
export interface ChapterContent {
  path: string;
  content: string;
  contentHash: string;
  mtimeMs: number;
}

/** LaTeX 项目中可在工作台打开的文件。path 始终是相对项目根的 `/` 路径。 */
export interface LatexFileInfo {
  path: string;
  name: string;
  size: number;
  mtimeMs: number;
}

export interface LatexFilesPayload {
  files: LatexFileInfo[];
  /** 当前主文件。旧项目没有 latex.json 时默认为 main.tex。 */
  mainFile: string;
}

export interface LatexFileContentPayload {
  path: string;
  content: string;
  contentHash: string;
  mtimeMs: number;
}

export type LatexWriteFilePayload =
  | { status: "saved"; file: LatexFileContentPayload }
  | { status: "conflict" };

export interface LatexMainFilePayload {
  mainFile: string;
}

export interface LatexEngineStatusPayload {
  state: "missing" | "ready" | "corrupt";
  version: string;
  cacheDir: string;
  cacheBytes: number;
  /** 后台正在安装引擎。 */
  installing: boolean;
}

/** 安装进度事件：经 run.event 推送，payload.type 为 latex.installProgress。 */
export interface LatexInstallProgress {
  type: "latex.installProgress";
  receivedBytes: number;
  totalBytes: number;
}

export interface LatexTrustPayload {
  trusted: boolean;
  /** created：在 WordHub 内新建的空文件夹；user：用户手动确认；untrusted：尚未信任。 */
  reason: "created" | "user" | "untrusted";
  updatedAt?: string;
}

export type LatexCompileStatusPayload =
  | "succeeded"
  | "failed"
  | "timeout"
  | "aborted"
  | "missing-tool"
  | "offline-cache-miss"
  | "untrusted";

export interface LatexDiagnosticLocationPayload {
  /** 规范化的项目内源码相对路径，使用 `/` 分隔。 */
  relativePath: string;
  /** 源码行号，从 1 开始。 */
  line: number;
}

export interface LatexDiagnosticPayload {
  severity: "error" | "warning";
  message: string;
  /** 仅可在工作台中打开的源码才有定位。 */
  location?: LatexDiagnosticLocationPayload;
}

export interface LatexCompileResultPayload {
  previewData?: Uint8Array;
  previewChapter?:string;
  status: LatexCompileStatusPayload;
  /** 给用户看的补充说明（例如未信任、引擎未安装）。 */
  message?: string;
  pdfPath?: string;
  logPath?: string;
  synctexPath?: string;
  missingTool?: string;
  exitCode: number | null;
  durationMs: number;
  truncated: boolean;
  /** 编译输出尾部，仅给用户界面显示，不得转交 Agent。 */
  log: string;
  /** 从本次编译输出提取的问题，仅供用户界面显示。 */
  diagnostics: LatexDiagnosticPayload[];
  /** 编译读取了项目外的绝对路径。 */
  readOutsideProject: boolean;
  /** 仅路径，绝不含内容。 */
  outsidePaths: string[];
}

export type LatexPdfPreviewPayload =
  | { status: "empty" }
  | { status: "unavailable"; message: string }
  | {
      status: "ready";
      mainFile: string;
      revision: string;
      compiledAt: string;
      stale: boolean;
      lastFailure?: LatexCompileStatusPayload;
      data: Uint8Array;
    };

export interface LatexSyncSourceToPdfPayload {
  page: number;
  x: number;
  y: number;
  width: number;
}

export interface LatexSyncPdfToSourcePayload {
  relativePath: string;
  line: number;
  column: number;
  page: number;
  x: number;
  y: number;
  width: number;
}

export interface AcademicMountPayload {
  id: string;
  label: string;
  path: string;
  readonly: true;
}

export interface AcademicConfigPayload {
  schemaVersion: 1;
  scenario: AcademicScenario;
  manuscriptDir: string;
  mounts: AcademicMountPayload[];
  templatePath?: string;
}

export interface AcademicConfigPatchPayload {
  scenario?: AcademicScenario;
  manuscriptDir?: string;
  mounts?: AcademicMountPayload[];
  templatePath?: string | null;
}

export interface AcademicWorkspaceRootPayload {
  id: string;
  label: string;
  kind: "project" | "mount";
  path: string;
  readonly: true;
  available: boolean;
}

export interface AcademicWorkspaceTreeEntryPayload {
  root: string;
  path: string;
  citationPath: string;
  name: string;
  kind: "directory" | "file";
  size?: number;
}

export interface AcademicWorkspaceTreePayload {
  root: string;
  basePath: string;
  entries: AcademicWorkspaceTreeEntryPayload[];
  truncated: boolean;
  totalShown: number;
  roots: AcademicWorkspaceRootPayload[];
}

export interface AcademicWorkspaceSearchMatchPayload {
  root: string;
  path: string;
  citationPath: string;
  line: number;
  text: string;
}

export interface AcademicWorkspaceSearchPayload {
  query: string;
  root: string;
  matches: AcademicWorkspaceSearchMatchPayload[];
  truncated: boolean;
  scannedFiles: number;
}

export interface AcademicWorkspaceReadPayload {
  root: string;
  path: string;
  citationPath: string;
  startLine: number;
  endLine: number;
  totalLines: number;
  hasMore: boolean;
  binary: boolean;
  content: string;
  numberedContent: string;
  notice?: string;
}

export interface AcademicChooseMountResultPayload {
  canceled: boolean;
  config?: AcademicConfigPayload;
  mount?: AcademicMountPayload;
}

export interface AcademicDocxTemplateSectionPayload {
  index: number;
  bodyIndex: number;
  level: 1 | 2 | 3 | 4;
  title: string;
  styleId?: string;
}

export interface AcademicDocxTemplateInspectionPayload {
  templatePath: string;
  fileName: string;
  headingStyles: {
    h1?: string;
    h2?: string;
    h3?: string;
    h4?: string;
  };
  bodyStyleId: string;
  sections: AcademicDocxTemplateSectionPayload[];
  hasToc: boolean;
  headerCount: number;
  footerCount: number;
  hasNumbering: boolean;
  hasCoverOrFrontMatter: boolean;
  marginsMm: {
    top?: number;
    bottom?: number;
    left?: number;
    right?: number;
  };
}

export interface AcademicChooseTemplateResultPayload {
  canceled: boolean;
  config?: AcademicConfigPayload;
  inspection?: AcademicDocxTemplateInspectionPayload;
}

export interface AcademicInspectTemplateResultPayload {
  configured: boolean;
  templatePath?: string;
  inspection?: AcademicDocxTemplateInspectionPayload;
  error?: string;
}

export interface AcademicExportTemplateDocxResultPayload {
  canceled: boolean;
  outPath?: string;
  templatePath?: string;
  bytes?: number;
  chapters?: number;
  matchedCount?: number;
  appendedCount?: number;
  preservedHeaders?: number;
  preservedFooters?: number;
  tocMarkedDirty?: boolean;
}

export type ThemePreference = "light" | "dark" | "system";
export type ResolvedTheme = "light" | "dark";
/** 界面语言，与写作语言无关。 */
export type Locale = "zh" | "en";

export interface CommandPayloads {
  "workspace.getSnapshot": undefined;
  "workspace.chooseFolder": { kind?: ProjectKind } | undefined;
  "project.listRecent": undefined;
  "project.manage": {action:"order";ids:string[]} | {action:"remove";id:string} | {action:"edit";id:string;name:string;kind:ProjectKind};
  "project.switch": { projectId: string };
  "session.list": { projectId: string };
  "session.create": { projectId: string; title: string; sessionId?: string };
  "session.rename": { projectId?: string; sessionId: string; title: string };
  "session.summary": { projectId: string; sessionId: string };
  /** 丢弃现有摘要，从头整理；在后台进行，进度见 session.summary 事件。 */
  "session.summary.rebuild": { projectId: string; sessionId: string };
  /** active=false 作废一条，true 恢复作者作废的条目。 */
  "session.summary.setEntry": { projectId: string; sessionId: string; entryId: string; active: boolean };
  "session.summary.source": { projectId: string; sessionId: string; runId: string };
  "decision.list": { projectId: string };
  /** sessionId 是作者当前所在的会话；source 由后台按 runId 取作者原话核对，手动新增时省略。 */
  "decision.add": {
    projectId: string;
    sessionId: string;
    kind: DecisionKind;
    text: string;
    /** 来自某一轮作者消息；entryId 表示从该会话摘要的条目升级。 */
    source?: { runId: string; entryId?: string };
  };
  /** 只传要改的字段；status 为 retired 撤回，active 恢复。 */
  "decision.update": {
    projectId: string;
    sessionId: string;
    id: string;
    text?: string;
    kind?: DecisionKind;
    status?: "active" | "retired";
  };
  "chat.list": { projectId: string; sessionId: string };
  "chat.saveAttachment": {
    projectId: string;
    name: string;
    mime?: string;
    dataBase64: string;
  };
  "chat.readAttachment": { projectId: string; path: string };
  "chat.removeAttachment": { projectId: string; path: string };
  "chapter.list": { projectId: string };
  "chapter.read": { projectId: string; path: string };
  "chapter.write": { projectId: string; path: string; content: string; expectedHash?: string | null; sessionId?: string };
  "chapter.undo": { projectId: string; path: string; sessionId?: string };
  "chapter.revisions": { projectId: string; path: string };
  "export.fonts": undefined;
  "agent.catalog": undefined;
  "agent.get": { name: string };
  "agent.save": { mode: "create" | "update"; agent: AgentFormPayload };
  "agent.delete": { name: string };
  "reference.list": undefined;
  "reference.import": undefined;
  "reference.read": { referenceId: string; chapterId: string };
  "reference.search": { query: string; referenceId?: string };
  "reference.delete": { referenceId: string };
  "reference.styleSamples": undefined;
  "reference.addStyleSample": { referenceId: string; chapterId: string; start: number; end: number };
  "reference.removeStyleSample": { index: number };
  "reference.update": { referenceId: string; patch: ReferencePatchPayload };
  "reference.collectionCreate": { name: string };
  "reference.collectionRename": { id: string; name: string };
  "reference.collectionDelete": { id: string };
  "reference.opened": { referenceId: string; chapterId: string };
  "reference.annotations": { referenceId: string };
  "reference.annotationAdd": { referenceId: string; chapterId: string; start: number; end: number; color?: AnnotationColor; note?: string };
  "reference.annotationUpdate": { referenceId: string; annotationId: string; note?: string | null; color?: AnnotationColor };
  "reference.annotationDelete": { referenceId: string; annotationId: string };
  "reference.cover": { referenceId: string };
  "export.run": {
    scope: "chapter" | "book";
    chapterPath?: string;
    format: NovelExportFormat;
    fonts?: { body?: string; heading?: string; latin?: string };
    bodySizePt?: number;
    lineSpacing?: number;
  };
  "chapter.watch": { projectId: string };
  "fact.list": { projectId: string };
  "fact.decide": { projectId: string; factIds: string[]; decision: "confirm" | "reject" };
  "facts.collection": { projectId: string };
  /** 用史官的模型逐章整理人物、关系、事件与伏笔；省略 chapters 时整理全部待整理的章。 */
  "facts.collect": { projectId: string; chapters?: string[] };
  "facts.collect.stop": { projectId: string };
  "graph.interview": {
    projectId: string;
    node: string;
    chapter: string;
    mode: "character" | "author";
    question: string;
    history: Array<{ role: "user" | "character"; text: string }>;
  };
  "graph.simulateEstimate": SimulationBasePayload & { rounds: number };
  "graph.simulateStep": SimulationBasePayload & {
    node: string;
    round: number;
    rounds: number;
    log: SimulationEntryPayload[];
  };
  "graph.simulateReport": SimulationBasePayload & {
    log: SimulationEntryPayload[];
  };
  "graph.simulateSave": SimulationBasePayload & {
    rounds: number;
    log: SimulationEntryPayload[];
    report: string;
  };
  "graph.aliasLink": {
    projectId: string;
    alias: string;
    canonical: string;
    chapter?: string;
  };
  "graph.aliasUnlink": { projectId: string; aliasId: string };
  "graph.knowledgeSet": {
    projectId: string;
    factId: string;
    character: string;
    mode: "knows" | "unaware";
    chapter?: string;
  };
  "graph.knowledgeClear": {
    projectId: string;
    factId: string;
    character: string;
  };
  "graph.interviewSave": {
    projectId: string;
    node: string;
    chapter: string;
    mode: "character" | "author";
    turns: Array<{ role: "user" | "character"; text: string; basis?: string[] }>;
  };
  "project.prefs.get": { projectId: string };
  "project.prefs.set": { projectId: string; autoReviewOnFinalize?: boolean; autoSessionSummary?: boolean; runBudgetUsd?: number | null };
  "run.start": { prompt: string; rawPrompt?: string; agentId?: string; mentions?: string[]; projectPath?: string; projectId?: string; sessionId?: string; runId?: string; attachments?: ChatAttachment[] };
  "run.estimate": { prompt: string; rawPrompt?: string; agentId?: string; projectPath?: string; workflow?: WorkflowId };
  "run.abort": { runId: string };
  "run.resume": { runId: string };
  "run.approve": { runId: string; approved: boolean };
  "challenge.decide": { workflowId: string; threadId: string; decision: "accept" | "keep" };
  "intake.answer": { projectId: string; sessionId: string; intakeId: string; questionId: string; value: string };
  "intake.confirm": { projectId: string; sessionId: string; intakeId: string };
  "run.restartWorker": undefined;
  "settings.credentialStatus": undefined;
  "settings.setCredential": { provider: string; secret: string };
  "settings.deleteCredential": { provider: string };
  "settings.providers": undefined;
  "settings.addProvider": {
    preset?: string;
    custom?: {
      id: string;
      label: string;
      baseUrl: string;
      api: "openai-completions" | "openai-responses" | "anthropic-messages";
      models: ProviderModelInputPayload[];
      origin?: ProviderOriginPayload;
    };
    /** 编辑已有的自定义服务商时为真。 */
    replace?: boolean;
  };
  "settings.updateProvider": {
    id: string;
    baseUrl?: string | null;
    extraModels?: ProviderModelInputPayload[];
    visibleModels?: string[] | null;
    pinnedModels?: string[];
  };
  "settings.removeProvider": { id: string };
  "settings.models": undefined;
  "settings.setAgentModel": { projectId?: string; agentId: string; model: { provider: string; id: string; reasoning: string } };
  "settings.resetAgentModel": { projectId?: string; agentId?: string } | undefined;
  "settings.testConnection": { provider: string; model?: string };
  "settings.setProviderEnabled": { id: string; enabled: boolean };
  "settings.fetchModels": {
    baseUrl: string;
    api: "openai-completions" | "openai-responses" | "anthropic-messages" | "google-generative-ai";
    provider?: string;
    apiKey?: string;
  };
  /** 用一个模型分别按三种协议各发一次极小请求（会产生少量费用）。 */
  "settings.probeEndpoint": { baseUrl: string; model: string; provider?: string; apiKey?: string };
  /** 已保存的服务商只需传 provider 与 model；接口和目录都查不到时会发一次极小请求（可能产生少量费用）。 */
  "settings.detectContextWindow": {
    model: string;
    baseUrl?: string;
    api?: CustomProviderApiPayload | "google-generative-ai";
    provider?: string;
    apiKey?: string;
  };
  /** contextWindow 为 null 表示恢复自动（目录值，否则默认值）。 */
  "settings.setModelContext": {
    provider: string;
    model: string;
    contextWindow: number | null;
    source?: ContextWindowSourcePayload;
  };
  "settings.providerBalance": { provider: string };
  "settings.scanCcSwitch": undefined;
  /** 用候选自己的密钥向服务商拉取模型列表。 */
  "settings.ccSwitchModels": { key: string };
  /** 重新导入已有配置时，models 传空数组表示只更新地址、协议和密钥。 */
  "settings.importCcSwitch": { items: Array<{ key: string; models: ProviderModelInputPayload[] }> };
  "latex.engineStatus": undefined;
  "latex.installEngine": undefined;
  "latex.cancelInstall": undefined;
  "latex.clearCache": undefined;
  "latex.files": { projectId: string };
  "latex.readFile": { projectId: string; path: string };
  "latex.writeFile": { projectId: string; path: string; content: string; expectedHash: string };
  "latex.setMainFile": { projectId: string; mainFile: string };
  "latex.trustStatus": { projectId: string };
  "latex.setTrust": { projectId: string; trusted: boolean };
  "latex.compile": {
    chapter?:string;
    drafts?: Array<{path:string;content:string}>;
    projectId: string;
    mainFile: string;
    /** 只使用 Tectonic 已有缓存，不联网下载宏包。 */
    onlyCached?: boolean;
  };
  "latex.readPdf": { projectId: string };
  "latex.exportPdf": { projectId: string; revision: string };
  "latex.syncSourceToPdf": {
    projectId: string;
    mainFile: string;
    relativePath: string;
    line: number;
    column?: number;
  };
  "latex.syncPdfToSource": {
    projectId: string;
    mainFile: string;
    page: number;
    x: number;
    y: number;
  };
  "latex.abort": { projectId: string; draftOnly?: boolean };
  "academic.getConfig": { projectId: string };
  "academic.setConfig": { projectId: string; patch: AcademicConfigPatchPayload };
  "academic.chooseMount": { projectId: string; label?: string };
  "academic.removeMount": { projectId: string; mountId: string };
  "academic.workspaceTree": {
    projectId: string;
    root?: string;
    path?: string;
    maxDepth?: number;
    maxEntries?: number;
    includeIgnored?: boolean;
  };
  "academic.workspaceSearch": {
    projectId: string;
    query: string;
    root?: string;
    path?: string;
    glob?: string;
    caseSensitive?: boolean;
    maxResults?: number;
    includeIgnored?: boolean;
  };
  "academic.workspaceRead": {
    projectId: string;
    path: string;
    root?: string;
    startLine?: number;
    endLine?: number;
  };
  "academic.chooseTemplate": { projectId: string };
  "academic.clearTemplate": { projectId: string };
  "academic.inspectTemplate": { projectId: string };
  "academic.exportTemplateDocx": {
    projectId: string;
    scope: "chapter" | "book";
    chapterPath?: string;
  };
  "app.setTheme": { preference: ThemePreference; resolved: ResolvedTheme };
  "app.setLocale": { locale: Locale };
  "app.updateState": undefined;
  "app.checkForUpdates": undefined;
  "app.downloadUpdate": undefined;
  "app.cancelUpdateDownload": undefined;
  "app.installUpdate": undefined;
  "app.setUpdatePrefs": AppUpdatePrefsPatch;
  "app.openReleasePage": { version?: string } | undefined;
}

export interface CommandResults {
  "workspace.getSnapshot": WorkspaceSnapshot;
  "workspace.chooseFolder": { path: string | null; projectId?: string; sessionId?: string; kind?: ProjectKind; name?:string };
  "project.manage": CommandResults["project.listRecent"];
  "project.switch": { path: string; projectId: string; name: string; sessionId: string; kind: ProjectKind };
  "project.listRecent": { projects: Array<{ id: string; name: string; folderPath: string; kind: ProjectKind; createdAt: string; updatedAt: string }> };
  "session.list": { sessions: Array<{ id: string; projectId: string; title: string; createdAt: string; updatedAt: string }> };
  "session.create": { session: { id: string; projectId: string; title: string; createdAt: string; updatedAt: string } };
  "session.rename": { sessionId: string };
  "session.summary": SessionSummaryState;
  "session.summary.rebuild": { started: boolean };
  "session.summary.setEntry": SessionSummaryState;
  "session.summary.source": SessionTurnSource;
  "decision.list": { decisions: ProjectDecision[] };
  "decision.add": { decisions: ProjectDecision[]; id: string };
  "decision.update": { decisions: ProjectDecision[] };
  "chat.list": { events: unknown[]; items: unknown[] };
  "chat.saveAttachment": ChatAttachment;
  "chat.readAttachment": {
    preview: "image" | "pdf" | "text" | "unsupported";
    kind: ChatAttachmentKind;
    mime: string;
    dataUrl?: string;
    text?: string;
    truncated?: boolean;
    note?: string;
  };
  "chat.removeAttachment": { removed: boolean };
  "chapter.list": { chapters: ChapterInfo[] };
  "chapter.read": ChapterContent;
  "chapter.write": { relativePath: string; contentHash: string; revision: { id: string; revisionNo: number; author: { type: string; id: string }; createdAt: string } };
  "chapter.undo": { relativePath: string; contentHash: string; revision: { id: string; revisionNo: number; author: { type: string; id: string }; createdAt: string } };
  "export.fonts": { presets: string[]; installed: string[] };
  "agent.catalog": { tools: string[]; writeScopes: string[]; readScopes: string[] };
  "agent.get": AgentFormPayload;
  "agent.save": { name: string };
  "agent.delete": { deleted: boolean };
  "reference.list": { references: ReferenceMetaPayload[]; collections: CollectionPayload[]; similarGroups: string[][] };
  "reference.import": {
    canceled: boolean;
    imported: Array<{ id: string; title: string; duplicate: boolean; similar: Array<{ id: string; title: string }> }>;
    failed: Array<{ name: string; error: string }>;
  };
  "reference.read": { referenceId: string; referenceTitle: string; chapterId: string; chapterTitle: string; totalChars: number; start: number; end: number; text: string };
  "reference.search": { hits: ReferenceHitPayload[] };
  "reference.delete": { deleted: boolean };
  "reference.styleSamples": { samples: Array<{ source: string; anchor?: string; text: string }>; limits: { count: number; minChars: number; maxChars: number } };
  "reference.addStyleSample": { count: number };
  "reference.removeStyleSample": { count: number };
  "reference.update": ReferenceMetaPayload;
  "reference.collectionCreate": CollectionPayload;
  "reference.collectionRename": CollectionPayload;
  "reference.collectionDelete": { deleted: boolean };
  "reference.opened": { ok: boolean };
  "reference.annotations": { annotations: AnnotationPayload[] };
  "reference.annotationAdd": AnnotationPayload;
  "reference.annotationUpdate": AnnotationPayload;
  "reference.annotationDelete": { deleted: boolean };
  "reference.cover": { dataUrl: string | null };
  "export.run": { canceled: boolean; path?: string; bytes?: number; chapters?: number };
  "chapter.revisions": { revisions: Array<{ id: string; revisionNo: number; status: string; contentHash: string; author: { type: string; id: string }; createdAt: string }> };
  "chapter.watch": { watching: boolean };
  "fact.list": {
    facts: NovelFact[];
    summaries: ChapterSummary[];
    finalized: string[];
    aliases: AliasLink[];
    knowledge: KnowledgeEntry[];
  };
  "fact.decide": { status: "confirmed" | "rejected" };
  "facts.collection": FactCollection;
  "facts.collect": FactCollection;
  "facts.collect.stop": FactCollection;
  "graph.interview": {
    answer: string;
    basis: Array<{
      ref: string;
      factId: string;
      chapter: string;
      kind: NovelFact["kind"];
      statement: string;
      quote: string;
    }>;
    warnings: string[];
    usage: { input: number; output: number; total: number; cost?: number };
    model: string;
  };
  "graph.interviewSave": { path: string };
  "graph.aliasLink": { aliasId: string };
  "graph.aliasUnlink": { aliasId: string };
  "graph.knowledgeSet": { factId: string };
  "graph.knowledgeClear": { factId: string };
  "graph.simulateEstimate": {
    calls: number;
    inputTokens: number;
    outputTokens: number;
  };
  "graph.simulateStep": {
    action: string;
    intent?: string;
    warnings: string[];
    usage: { input: number; output: number; total: number; cost?: number };
    model: string;
  };
  "graph.simulateReport": {
    report: string;
    usage: { input: number; output: number; total: number; cost?: number };
    model: string;
  };
  "graph.simulateSave": { path: string };
  /** autoSessionSummary 默认开启。 */
  "project.prefs.get": { autoReviewOnFinalize: boolean; autoSessionSummary: boolean; runBudgetUsd: number | null };
  "project.prefs.set": { autoReviewOnFinalize: boolean; autoSessionSummary: boolean; runBudgetUsd: number | null };
  "run.start": { runId: string; projectId?: string; sessionId?: string };
  "run.estimate": { inputTokens: number; outputTokens: number; costUsd: number; unpricedModels?: string[]; tasks: unknown[]; workflow?: string; label?: string };
  "run.abort": { runId: string; aborted: boolean };
  "run.resume": { runId: string; resumed: boolean };
  "run.approve": { runId: string; approved: boolean };
  "challenge.decide": { workflowId: string; threadId: string; decision: "accept" | "keep" };
  "intake.answer": { intakeId: string; questionId: string };
  "intake.confirm": { intakeId: string; confirmed: boolean };
  "run.restartWorker": { worker: WorkspaceSnapshot["worker"] };
  "settings.credentialStatus": { encryptionAvailable: boolean; saved: string[] };
  "settings.setCredential": { saved: boolean };
  "settings.deleteCredential": { deleted: boolean };
  "settings.providers": {
    presets: Array<{ id: string; label: string; baseUrl?: string; api?: string; modelCount: number; added: boolean }>;
    providers: Array<{
      id: string;
      label: string;
      kind: "builtin" | "openai-compatible" | "custom";
      enabled: boolean;
      baseUrl?: string;
      defaultBaseUrl?: string;
      api?: string;
      modelCount: number;
      visibleCount?: number;
      removable: boolean;
      userDefined: boolean;
      visibleModels?: string[];
      pinnedModels?: string[];
      models: ProviderModelEntryPayload[];
      origin?: ProviderOriginPayload;
      auth: { configured: boolean; source?: string };
    }>;
  };
  "settings.addProvider": { saved: boolean };
  "settings.updateProvider": { saved: boolean };
  "settings.removeProvider": { saved: boolean };
  "settings.models": {
    agents: Array<{
      id: string;
      displayName: string;
      description?: string;
      avatar?: { glyph?: string; color?: string };
      model: { provider: string; id: string; reasoning: string };
      modelScope?: "project" | "global" | "default";
      source: string;
    }>;
    providers: Array<{
      id: string;
      label: string;
      userDefined?: boolean;
      visibleModels?: string[];
      pinnedModels?: string[];
      auth?: { configured: boolean; source?: string };
      models: ProviderModelEntryPayload[];
    }>;
    hasProjectFolder?: boolean;
    projectOverrideCount?: number;
    globalOverrideCount?: number;
    errors?: string[];
  };
  "settings.setAgentModel": { saved: boolean };
  "settings.resetAgentModel": { reset: boolean };
  "settings.testConnection": { ok: boolean; message: string; model?: string; latencyMs?: number };
  "settings.setProviderEnabled": { saved: boolean };
  "settings.fetchModels": {
    models: Array<{
      id: string;
      label: string;
      contextWindow?: number;
      contextWindowSource?: "remote" | "catalog";
      maxOutputTokens?: number;
      reasoning: boolean;
      supportedReasoning?: string[];
      inputUsdPerMillion?: number;
      outputUsdPerMillion?: number;
      cacheReadUsdPerMillion?: number;
      source: "remote" | "catalog" | "unknown";
    }>;
  };
  "settings.probeEndpoint": { results: EndpointProbePayload[]; recommended?: CustomProviderApiPayload };
  /** 没检测到时不返回数值，message 说明原因。 */
  "settings.detectContextWindow": { contextWindow?: number; source?: "remote" | "catalog" | "probe"; message?: string };
  "settings.setModelContext": { saved: boolean };
  /** supported=false 表示该服务商没有已知的余额接口。 */
  "settings.providerBalance": { supported: boolean; remaining?: number; unit?: string; planName?: string; message?: string };
  "settings.scanCcSwitch": {
    found: boolean;
    path: string;
    candidates: CcSwitchCandidatePayload[];
    skipped: Array<{ app: string; name: string; reason: string }>;
    error?: string;
  };
  "settings.ccSwitchModels": CommandResults["settings.fetchModels"];
  "settings.importCcSwitch": {
    results: Array<{ key: string; ok: boolean; provider?: string; updated?: boolean; message?: string }>;
  };
  "latex.engineStatus": LatexEngineStatusPayload;
  "latex.installEngine": { canceled: boolean; status: LatexEngineStatusPayload };
  "latex.cancelInstall": { canceled: boolean };
  "latex.clearCache": LatexEngineStatusPayload;
  "latex.files": LatexFilesPayload;
  "latex.readFile": LatexFileContentPayload;
  "latex.writeFile": LatexWriteFilePayload;
  "latex.setMainFile": LatexMainFilePayload;
  "latex.trustStatus": LatexTrustPayload;
  "latex.setTrust": LatexTrustPayload;
  "latex.compile": LatexCompileResultPayload;
  "latex.readPdf": LatexPdfPreviewPayload;
  "latex.exportPdf": { canceled: boolean; path?: string };
  "latex.syncSourceToPdf": LatexSyncSourceToPdfPayload | null;
  "latex.syncPdfToSource": LatexSyncPdfToSourcePayload | null;
  "latex.abort": { aborted: boolean };
  "academic.getConfig": AcademicConfigPayload;
  "academic.setConfig": AcademicConfigPayload;
  "academic.chooseMount": AcademicChooseMountResultPayload;
  "academic.removeMount": AcademicConfigPayload;
  "academic.workspaceTree": AcademicWorkspaceTreePayload;
  "academic.workspaceSearch": AcademicWorkspaceSearchPayload;
  "academic.workspaceRead": AcademicWorkspaceReadPayload;
  "academic.chooseTemplate": AcademicChooseTemplateResultPayload;
  "academic.clearTemplate": AcademicConfigPayload;
  "academic.inspectTemplate": AcademicInspectTemplateResultPayload;
  "academic.exportTemplateDocx": AcademicExportTemplateDocxResultPayload;
  "app.setTheme": { applied: boolean };
  "app.setLocale": { applied: boolean };
  "app.updateState": AppUpdateState;
  "app.checkForUpdates": AppUpdateState;
  "app.downloadUpdate": AppUpdateState;
  "app.cancelUpdateDownload": AppUpdateState;
  "app.installUpdate": { installing: boolean };
  "app.setUpdatePrefs": AppUpdateState;
  "app.openReleasePage": { opened: boolean; url: string };
}

export interface AppEvent {
  type: "worker.state" | "run.event" | "workspace.snapshot" | "app.update";
  payload: unknown;
}

export type InvokeRequest<C extends WorkspaceCommand> = {
  command: C;
  payload: CommandPayloads[C];
};

export type InvokeResponse<C extends WorkspaceCommand> = CommandResults[C];
