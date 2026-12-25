import type { Models } from "@earendil-works/pi-ai";
import type {
  AcademicConfigPatchPayload,
  CommandPayloads,
  ProjectKind,
} from "@wordhub/contracts";
import type { ModelRef } from "../types.js";
import type { AgentFormInput } from "../agents/custom.js";
import type { ExportRequest } from "../export/run.js";
import type { MetaPatch } from "../references/shelf.js";
import type { CustomProviderInput } from "../models/providers.js";
import type {
  AliasLinkRequest,
  AliasUnlinkRequest,
  KnowledgeClearRequest,
  KnowledgeSetRequest,
} from "../graph/links.js";
import type {
  InterviewRequest,
  InterviewSaveRequest,
  SimulationEstimateRequest,
  SimulationReportRequest,
  SimulationSaveRequest,
  SimulationStepRequest,
} from "../graph/service.js";
import type { LatexService } from "../latex/service.js";
import type { RunRequest } from "./run-types.js";

export type RuntimeRequest =
  | { type: "init"; storageRoot?: string; requestId?: string }
  | {
      type: "project.create";
      name: string;
      folderPath: string;
      projectId?: string;
      kind?: ProjectKind;
      requestId: string;
    }
  | { type: "project.listRecent"; requestId: string }
  | {
      type: "project.manage";
      requestId: string;
      change: CommandPayloads["project.manage"];
    }
  | { type: "project.switch"; requestId: string; projectId: string }
  | {
      type: "session.create";
      projectId: string;
      title: string;
      sessionId?: string;
      requestId: string;
    }
  | { type: "session.list"; projectId: string; requestId: string }
  | {
      type: "session.rename";
      sessionId: string;
      title: string;
      projectId?: string;
      requestId: string;
    }
  | (CommandPayloads["session.summary"] & {
      type: "session.summary";
      requestId: string;
    })
  | (CommandPayloads["session.summary.rebuild"] & {
      type: "session.summary.rebuild";
      mode?: "live" | "mock";
      requestId: string;
    })
  | (CommandPayloads["session.summary.setEntry"] & {
      type: "session.summary.setEntry";
      requestId: string;
    })
  | (CommandPayloads["session.summary.source"] & {
      type: "session.summary.source";
      requestId: string;
    })
  | (CommandPayloads["decision.list"] & {
      type: "decision.list";
      requestId: string;
    })
  | (CommandPayloads["decision.add"] & {
      type: "decision.add";
      requestId: string;
    })
  | (CommandPayloads["decision.update"] & {
      type: "decision.update";
      requestId: string;
    })
  | {
      type: "chat.list";
      projectId: string;
      sessionId: string;
      requestId: string;
    }
  | {
      type: "attachment.extract";
      folder: string;
      path: string;
      requestId: string;
    }
  | { type: "chapter.list"; projectId: string; requestId: string }
  | {
      type: "chapter.read";
      projectId: string;
      path: string;
      requestId: string;
    }
  | {
      type: "chapter.write";
      projectId: string;
      folderPath: string;
      path: string;
      content: string;
      expectedHash?: `sha256:${string}` | null;
      sessionId?: string;
      requestId: string;
    }
  | {
      type: "chapter.undo";
      projectId: string;
      folderPath: string;
      path: string;
      sessionId?: string;
      requestId: string;
    }
  | {
      type: "chapter.revisions";
      projectId: string;
      path: string;
      requestId: string;
    }
  | { type: "chapter.watch"; projectId: string; requestId: string }
  | { type: "export.fonts"; requestId: string }
  | { type: "reference.list"; folder: string; requestId: string }
  | {
      type: "reference.import";
      folder: string;
      files: string[];
      requestId: string;
    }
  | {
      type: "reference.read";
      folder: string;
      referenceId: string;
      chapterId: string;
      requestId: string;
    }
  | {
      type: "reference.search";
      folder: string;
      query: string;
      referenceId?: string;
      requestId: string;
    }
  | {
      type: "reference.delete";
      folder: string;
      referenceId: string;
      requestId: string;
    }
  | { type: "reference.styleSamples"; folder: string; requestId: string }
  | {
      type: "reference.update";
      folder: string;
      referenceId: string;
      patch: MetaPatch;
      requestId: string;
    }
  | {
      type: "reference.collectionCreate";
      folder: string;
      name: string;
      requestId: string;
    }
  | {
      type: "reference.collectionRename";
      folder: string;
      id: string;
      name: string;
      requestId: string;
    }
  | {
      type: "reference.collectionDelete";
      folder: string;
      id: string;
      requestId: string;
    }
  | {
      type: "reference.opened";
      folder: string;
      referenceId: string;
      chapterId: string;
      requestId: string;
    }
  | {
      type: "reference.annotations";
      folder: string;
      referenceId: string;
      requestId: string;
    }
  | {
      type: "reference.annotationAdd";
      folder: string;
      referenceId: string;
      chapterId: string;
      start: number;
      end: number;
      color?: "yellow" | "green" | "blue" | "pink";
      note?: string;
      requestId: string;
    }
  | {
      type: "reference.annotationUpdate";
      folder: string;
      referenceId: string;
      annotationId: string;
      note?: string | null;
      color?: "yellow" | "green" | "blue" | "pink";
      requestId: string;
    }
  | {
      type: "reference.annotationDelete";
      folder: string;
      referenceId: string;
      annotationId: string;
      requestId: string;
    }
  | {
      type: "reference.coverFile";
      folder: string;
      referenceId: string;
      requestId: string;
    }
  | {
      type: "reference.addStyleSample";
      folder: string;
      projectId: string;
      sessionId?: string;
      referenceId: string;
      chapterId: string;
      start: number;
      end: number;
      requestId: string;
    }
  | {
      type: "reference.removeStyleSample";
      folder: string;
      projectId: string;
      sessionId?: string;
      index: number;
      requestId: string;
    }
  | { type: "agent.catalog"; projectPath?: string; requestId: string }
  | { type: "agent.get"; projectPath: string; name: string; requestId: string }
  | {
      type: "agent.save";
      projectPath: string;
      mode: "create" | "update";
      agent: AgentFormInput;
      requestId: string;
    }
  | {
      type: "agent.delete";
      projectPath: string;
      name: string;
      requestId: string;
    }
  | ({
      type: "export.run";
      projectId?: string;
      requestId: string;
    } & ExportRequest)
  | { type: "fact.list"; projectId: string; requestId: string }
  | ({ type: "graph.interview"; requestId: string } & InterviewRequest)
  | ({ type: "graph.interviewSave"; requestId: string } & InterviewSaveRequest)
  | ({ type: "graph.aliasLink"; requestId: string } & AliasLinkRequest)
  | ({ type: "graph.aliasUnlink"; requestId: string } & AliasUnlinkRequest)
  | ({ type: "graph.knowledgeSet"; requestId: string } & KnowledgeSetRequest)
  | ({
      type: "graph.knowledgeClear";
      requestId: string;
    } & KnowledgeClearRequest)
  | ({
      type: "graph.simulateEstimate";
      requestId: string;
    } & SimulationEstimateRequest)
  | ({ type: "graph.simulateStep"; requestId: string } & SimulationStepRequest)
  | ({
      type: "graph.simulateReport";
      requestId: string;
    } & SimulationReportRequest)
  | ({ type: "graph.simulateSave"; requestId: string } & SimulationSaveRequest)
  | { type: "project.prefs.get"; projectId: string; requestId: string }
  | {
      type: "project.prefs.set";
      projectId: string;
      autoReviewOnFinalize?: boolean;
      autoSessionSummary?: boolean;
      runBudgetUsd?: number | null;
      requestId: string;
    }
  | (CommandPayloads["fact.decide"] & {
      type: "fact.decide";
      requestId: string;
    })
  | (CommandPayloads["facts.collection"] & {
      type: "facts.collection";
      requestId: string;
    })
  | (CommandPayloads["facts.collect"] & {
      type: "facts.collect";
      mode?: "live" | "mock";
      requestId: string;
    })
  | (CommandPayloads["facts.collect.stop"] & {
      type: "facts.collect.stop";
      requestId: string;
    })
  | {
      type: "file.write";
      projectId: string;
      folderPath: string;
      relativePath: string;
      content: string;
      sessionId?: string;
      artifactId?: string;
      runId?: string;
      taskId?: string;
      expectedHash?: `sha256:${string}` | null;
      conflictPolicy?: "reject" | "keep-both";
      requestId: string;
    }
  | {
      type: "file.undo";
      projectId: string;
      folderPath: string;
      relativePath: string;
      artifactId: string;
      sessionId?: string;
      requestId: string;
    }
  | {
      type: "run.approve";
      runId: string;
      approved: boolean;
      requestId: string;
    }
  | { type: "settings.models"; projectPath?: string; requestId: string }
  | {
      type: "settings.testConnection";
      provider: string;
      model?: string;
      projectPath?: string;
      requestId: string;
    }
  | { type: "settings.providers"; projectPath?: string; requestId: string }
  | {
      type: "settings.addProvider";
      preset?: string;
      custom?: CustomProviderInput;
      replace?: boolean;
      requestId: string;
    }
  | {
      type: "settings.updateProvider";
      projectPath?: string;
      id: string;
      baseUrl?: string | null;
      extraModels?: CustomProviderInput["models"];
      visibleModels?: string[] | null;
      pinnedModels?: string[];
      requestId: string;
    }
  | {
      type: "settings.removeProvider";
      id: string;
      projectPath?: string;
      requestId: string;
    }
  | {
      type: "settings.setProviderEnabled";
      id: string;
      enabled: boolean;
      projectPath?: string;
      requestId: string;
    }
  | {
      type: "settings.fetchModels";
      baseUrl: string;
      api: CustomProviderInput["api"] | "google-generative-ai";
      /** 已保存的服务商ID，未填apiKey时用它的已存密钥或环境变量。 */
      provider?: string;
      apiKey?: string;
      requestId: string;
    }
  | {
      type: "settings.probeEndpoint";
      baseUrl: string;
      model: string;
      /** 已保存的服务商ID，未填apiKey时用它的已存密钥或环境变量。 */
      provider?: string;
      apiKey?: string;
      requestId: string;
    }
  | (CommandPayloads["settings.detectContextWindow"] & {
      type: "settings.detectContextWindow";
      /** 主进程取出的已保存密钥，与用户刚填的 apiKey 分开传。 */
      savedApiKey?: string;
      requestId: string;
    })
  | (CommandPayloads["settings.setModelContext"] & {
      type: "settings.setModelContext";
      requestId: string;
    })
  | {
      type: "settings.providerBalance";
      provider: string;
      apiKey?: string;
      requestId: string;
    }
  | { type: "latex.engineStatus"; requestId: string }
  | { type: "latex.installEngine"; requestId: string }
  | { type: "latex.cancelInstall"; requestId: string }
  | { type: "latex.clearCache"; requestId: string }
  | { type: "latex.files"; projectId: string; requestId: string }
  | { type: "latex.readPdf"; projectId: string; requestId: string }
  | {
      type: "latex.syncSourceToPdf";
      projectId: string;
      mainFile: string;
      relativePath: string;
      line: number;
      column?: number;
      requestId: string;
    }
  | {
      type: "latex.syncPdfToSource";
      projectId: string;
      mainFile: string;
      page: number;
      x: number;
      y: number;
      requestId: string;
    }
  | {
      type: "latex.readFile";
      projectId: string;
      path: string;
      requestId: string;
    }
  | (CommandPayloads["latex.writeFile"] & {
      type: "latex.writeFile";
      requestId: string;
    })
  | {
      type: "latex.setMainFile";
      projectId: string;
      mainFile: string;
      requestId: string;
    }
  | { type: "latex.trustStatus"; projectId: string; requestId: string }
  | {
      type: "latex.setTrust";
      projectId: string;
      trusted: boolean;
      requestId: string;
    }
  | {
      type: "latex.compile";
      chapter?: string;
      drafts?: CommandPayloads["latex.compile"]["drafts"];
      projectId: string;
      mainFile: string;
      /** 只使用 Tectonic 已有缓存，不联网下载宏包。 */
      onlyCached?: boolean;
      /** 仅测试模式：主进程传入假引擎路径。 */
      tectonicOverride?: string;
      requestId: string;
    }
  | {
      type: "latex.abort";
      projectId: string;
      draftOnly?: boolean;
      requestId: string;
    }
  | { type: "academic.getConfig"; projectId: string; requestId: string }
  | {
      type: "academic.setConfig";
      projectId: string;
      patch: AcademicConfigPatchPayload;
      requestId: string;
    }
  | {
      type: "academic.addMount";
      projectId: string;
      folderPath: string;
      label?: string;
      requestId: string;
    }
  | {
      type: "academic.removeMount";
      projectId: string;
      mountId: string;
      requestId: string;
    }
  | {
      type: "academic.workspaceTree";
      projectId: string;
      root?: string;
      path?: string;
      maxDepth?: number;
      maxEntries?: number;
      includeIgnored?: boolean;
      requestId: string;
    }
  | {
      type: "academic.workspaceSearch";
      projectId: string;
      query: string;
      root?: string;
      path?: string;
      glob?: string;
      caseSensitive?: boolean;
      maxResults?: number;
      includeIgnored?: boolean;
      requestId: string;
    }
  | {
      type: "academic.workspaceRead";
      projectId: string;
      path: string;
      root?: string;
      startLine?: number;
      endLine?: number;
      requestId: string;
    }
  | {
      type: "academic.setTemplate";
      projectId: string;
      templatePath: string;
      requestId: string;
    }
  | { type: "academic.clearTemplate"; projectId: string; requestId: string }
  | { type: "academic.inspectTemplate"; projectId: string; requestId: string }
  | {
      type: "academic.exportTemplateDocx";
      projectId: string;
      scope: "chapter" | "book";
      chapterPath?: string;
      outPath: string;
      requestId: string;
    }
  | { type: "credentials.sync"; keys: Record<string, string> }
  | {
      type: "run.estimate";
      prompt: string;
      rawPrompt?: string;
      agentId?: string;
      projectPath?: string;
      workflow?: RunRequest["workflow"];
      requestId: string;
    }
  | {
      type: "settings.setAgentModel";
      projectPath?: string;
      agentId: string;
      model: ModelRef;
      requestId: string;
    }
  | {
      type: "settings.resetAgentModel";
      projectPath?: string;
      agentId?: string;
      requestId: string;
    }
  | RunRequest
  | { type: "run.resume"; runId: string; requestId: string }
  | {
      type: "challenge.decide";
      workflowId: string;
      threadId: string;
      decision: "accept" | "keep";
      requestId: string;
    }
  | {
      type: "intake.answer";
      projectId: string;
      sessionId: string;
      intakeId: string;
      questionId: string;
      value: string;
      requestId: string;
      mode?: "live" | "mock";
    }
  | {
      type: "intake.confirm";
      projectId: string;
      sessionId: string;
      intakeId: string;
      requestId: string;
      mode?: "live" | "mock";
    }
  | { type: "abort"; runId: string };

export type ExecutorOptions = {
  storageRoot: string;
  workspaceRoot: string;
  models?: Models;
  mockModels?: Models;
  post: (message: Record<string, unknown>) => void;
  /** 仅供测试注入：替换工作流里的编译检查。 */
  checkLatex?: LatexService["check"];
  /** 仅供测试：模拟运行也用 mockModels 整理会话摘要，默认不整理。 */
  summarizeMock?: boolean;
};
/** 独立于Electron的运行编排模块；产品与faux测试跨同一个接口。 */
