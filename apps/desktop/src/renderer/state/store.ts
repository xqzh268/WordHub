import { create } from "zustand";
import {
  type AcademicConfigPatchPayload,
  type AcademicConfigPayload,
  type AliasLink,
  type AppEvent,
  type AppUpdateState,
  type ChapterInfo,
  type ChapterSummary,
  CHAT_ATTACHMENT_LIMITS,
  type CommandPayloads,
  type CommandResults,
  type KnowledgeEntry,
  type FactCollection,
  type FactCollectionMessage,
  type NovelFact,
  type ProjectDecision,
  type ProjectDecisionsMessage,
  type ProjectKind,
  type SessionSummaryMessage,
  type SessionSummaryState,
  type ThemePreference,
  type WorkspaceSnapshot,
} from "@wordhub/contracts";
import {
  DEFAULT_MANUSCRIPT_DIR,
  isDocumentPath,
  normalizeDocumentPath,
} from "@wordhub/academic";
import { isChapterPath, normalizeChapterPath } from "@wordhub/novel";
import {
  type AgentMeta,
  agentByName,
  customAgentsFromModels,
  registerCustomAgents,
  routeMessage,
  setActiveProjectKind,
  toBackendMentions,
} from "../lib/agents";
import { DEMO_CHAPTER, DEMO_PROJECT, demoSessions } from "../lib/demo";
import { toBackendCommand } from "../lib/commands";
import { prepareAttachmentFile } from "../lib/attachments";
import { cleanIpcError } from "../lib/errors";
import { handleApproval } from "./approvalHandlers";
import { handleIntake } from "./intakeHandlers";
import { createLatestReader } from "./latestReader";
import { CHOICES } from "./choices";
import { type Prefs, type ReadingFont, loadPrefs, savePrefs } from "./prefs";
import { restoreItems } from "./restore";
import { handleRun } from "./runHandlers";
import { createSummaryReader } from "./sessionSummary";
import { uid } from "./util";
import { handleWorkflow } from "./workflowHandlers";
import type { RunMessage } from "./messages";
import {
  type PaperDoc,
  chapterFromPrompt,
  needsReload,
  paperFromText,
  pickActiveChapter,
} from "./chapters";
export { resolveTheme, type ReadingFont } from "./prefs";
import type {
  ChatItem,
  PaperTab,
  RenderableAttachment,
  Session,
  View,
  WorkerState,
} from "./types";
import { m } from "../../i18n";

export type SettingsTab = "models" | "writing" | "appearance";

const emptySession = (title: string): Session => ({
  id: uid("s"),
  title,
  items: [],
});

function runEstimateNotice(
  estimate: CommandResults["run.estimate"] | undefined,
  budget: number | null | undefined,
): string | undefined {
  if (!estimate && budget == null) return undefined;
  const estimateText = estimate
    ? m("{label}预估：约{input}输入Token、{output}输出Token，{cost}美元。", {
        label: estimate.label ?? m("本次运行"),
        input: estimate.inputTokens,
        output: estimate.outputTokens,
        cost: estimate.costUsd.toFixed(4),
      })
    : m("本次费用暂无法预估。");
  let budgetText = m("项目预算暂无法读取。已保存的上限仍适用。");
  if (budget === null) budgetText = m("运行不设上限。");
  else if (budget !== undefined)
    budgetText = m(
      "本次运行预算上限：{n} 美元。每次调用按模型的上下文与输出上限预留费用。即使预估低于上限，运行也会在余额不足以发起下一次调用时停止。",
      { n: budget },
    );
  const unknown = estimate?.unpricedModels;
  if (!unknown?.length) return estimateText + budgetText;
  const unknownText =
    budget == null
      ? m("这部分费用未计入预估。")
      : m("启用预算时无法调用这些模型。");
  return [
    estimateText,
    budgetText,
    m("注意：{models} 的价格未知。", { models: unknown.join("、") }),
    unknownText,
    m("可在服务商设置中补充价格。"),
  ].join("");
}

function isActiveDocPath(
  filePath: string,
  kind: ProjectKind | undefined,
  manuscriptDir = DEFAULT_MANUSCRIPT_DIR,
): boolean {
  return kind === "academic"
    ? isDocumentPath(filePath, manuscriptDir)
    : isChapterPath(filePath);
}

function latestPaperFromEvents(
  events: unknown[],
  kind?: ProjectKind,
  manuscriptDir = DEFAULT_MANUSCRIPT_DIR,
) {
  for (const event of [...events].reverse()) {
    if (!event || typeof event !== "object") continue;
    const value = event as Record<string, unknown>;
    if (value.type !== "file.updated") continue;
    const payload = value.payload;
    if (!payload || typeof payload !== "object") continue;
    const data = payload as Record<string, unknown>;
    if (
      typeof data.path === "string" &&
      typeof data.text === "string" &&
      isActiveDocPath(data.path, kind, manuscriptDir)
    )
      return paperFromText(data.path, data.text);
  }
  return undefined;
}

export type State = Prefs & {
  demo: boolean;
  view: View;
  paperTab: PaperTab;
  project: {
    id?: string;
    name: string;
    folder: string | null;
    kind?: ProjectKind;
  };
  academicConfig: AcademicConfigPayload | null;
  worker: WorkerState;
  sessions: Session[];
  activeSessionId: string;
  /** 各会话的滚动摘要，键见 summaryKey。 */
  sessionSummaries: Record<string, SessionSummaryState>;
  /** 各项目的决定，键为项目编号；含已撤回的。 */
  decisions: Record<string, ProjectDecision[]>;
  paper: PaperDoc | null;
  /** 磁盘上的项目章节/文稿，按章号排序。 */
  chapters: ChapterInfo[];
  activeChapter: string | null;
  /** 史官/记录员抽取的事实（待确认 / 已确认 / 已驳回），来自事件日志投影 */
  facts: NovelFact[];
  summaries: ChapterSummary[];
  finalized: string[];
  aliases: AliasLink[];
  knowledge: KnowledgeEntry[];
  activeRunId: string | null;
  composer: string;
  /** 待发送的附件（已落盘到项目 .wordhub/attachments）。 */
  composerAttachments: RenderableAttachment[];
  composerUploading: boolean;
  composerError?: string;
  /** 各 Agent 当前分配的模型（provider/id），来自 settings.models。 */
  agentModelKeys: Record<string, string>;
  /** 各角色实际配置的思考强度，与 agentModelKeys 同步。 */
  agentReasoning: Record<string, string>;
  /** 已登记模型是否支持图片输入；未知能力不出现在表中。 */
  modelImageSupport: Record<string, boolean>;

  setTheme(theme: ThemePreference): void;
  setReading(reading: ReadingFont): void;
  setLocale(locale: Prefs["locale"]): void;
  setView(view: View): void;
  settingsTab: SettingsTab;
  setSettingsTab(tab: SettingsTab): void;
  openUpdateSettings(): void;
  appUpdate: AppUpdateState | null;
  setPaperTab(tab: PaperTab): void;
  refreshAcademicConfig(): Promise<void>;
  updateAcademicConfig(patch: AcademicConfigPatchPayload): Promise<void>;
  chooseAcademicMount(): Promise<boolean>;
  removeAcademicMount(mountId: string): Promise<void>;
  chooseAcademicTemplate(): Promise<boolean>;
  clearAcademicTemplate(): Promise<void>;
  refreshFacts(): Promise<void>;
  decideFacts(
    factIds: readonly string[],
    decision: "confirm" | "reject",
  ): Promise<void>;
  /** 整本书整理的进度；还没读到时为 null。 */
  factCollection: FactCollection | null;
  refreshFactCollection(): Promise<void>;
  collectFacts(chapters?: string[]): Promise<void>;
  stopCollectingFacts(): Promise<void>;
  selectChapter(path: string): Promise<void>;
  syncChapters(preferred?: string): Promise<void>;
  watchChapters(): Promise<void>;
  setComposer(text: string): void;
  addComposerAttachments(files: FileList | File[]): Promise<void>;
  removeComposerAttachment(id: string): Promise<void>;
  clearComposerError(): void;
  mention(agentName: string): void;
  /** 模型配置有变化（设置页或侧栏切换）后递增，侧栏据此重新读取 */
  modelsVersion: number;
  /** 纸面正在编辑：此时不切换章节，避免丢掉未保存的修改 */
  paperEditing: boolean;
  /** 项目里自建的 Agent 展示信息（内置的在 lib/agents） */
  customAgents: AgentMeta[];
  setCustomAgents(list: AgentMeta[]): void;
  /** 重新读取项目里的自建 Agent（手写或外部新增的 AGENT.md 不用重启就能生效） */
  refreshAgents(): Promise<void>;
  setPaperEditing(editing: boolean): void;
  bumpModels(): void;
  newSession(): Promise<void>;
  selectSession(id: string): Promise<void>;
  refreshSessionSummary(sessionId: string): Promise<void>;
  /** active=false 作废一条，true 恢复。失败时抛出，由面板就地显示。 */
  setSummaryEntry(
    sessionId: string,
    entryId: string,
    active: boolean,
  ): Promise<void>;
  /** 返回是否已开始整理。 */
  rebuildSessionSummary(sessionId: string): Promise<boolean>;
  refreshDecisions(): Promise<void>;
  /** 记到当前会话名下，返回新编号。失败时抛出，由发起处就地显示。 */
  addDecision(
    input: Pick<CommandPayloads["decision.add"], "kind" | "text" | "source">,
  ): Promise<string>;
  updateDecision(
    id: string,
    patch: Pick<CommandPayloads["decision.update"], "kind" | "text" | "status">,
  ): Promise<void>;
  openProject(
    target: { kind: ProjectKind } | { projectId: string },
  ): Promise<boolean>;
  restartWorker(): Promise<void>;
  send(text: string): Promise<void>;
  abort(): Promise<void>;
  resumeRun(runId: string): Promise<void>;
  resolveApproval(itemId: string, choice: string): void;
  answerQuestion(
    item: Extract<ChatItem, { kind: "question" }>,
    value: string,
  ): Promise<void>;
  confirmIntake(item: Extract<ChatItem, { kind: "question" }>): Promise<void>;
  handleEvent(event: AppEvent): void;
};

const isDemo = new URLSearchParams(window.location.search).get("demo") === "1";

const initialSessions = isDemo ? demoSessions() : [emptySession(m("新会话"))];

export const useWorkbench = create<State>((set, get) => {
  const patchItems = (
    sessionId: string,
    update: (items: ChatItem[]) => ChatItem[],
  ) =>
    set((state) => ({
      sessions: state.sessions.map((session) =>
        session.id === sessionId
          ? { ...session, items: update(session.items) }
          : session,
      ),
    }));

  const patchRun = (
    runId: string,
    update: (
      item: Extract<ChatItem, { kind: "agent" }>,
    ) => Extract<ChatItem, { kind: "agent" }>,
  ) =>
    set((state) => ({
      sessions: state.sessions.map((session) => ({
        ...session,
        items: session.items.map((item) =>
          item.kind === "agent" && item.runId === runId ? update(item) : item,
        ),
      })),
    }));

  const summaries = createSummaryReader(
    async (projectId, sessionId) =>
      window.wordhub?.invoke("session.summary", { projectId, sessionId }),
    (key, summary) =>
      set((state) => ({
        sessionSummaries: { ...state.sessionSummaries, [key]: summary },
      })),
  );
  const decisions = createLatestReader<[string], ProjectDecision[]>(
    async (projectId) =>
      (await window.wordhub?.invoke("decision.list", { projectId }))?.decisions,
    (list, projectId) =>
      set((state) => ({
        decisions: { ...state.decisions, [projectId]: list },
      })),
  );

  return {
    ...loadPrefs(),
    demo: isDemo,
    view: "workspace",
    settingsTab: "models",
    appUpdate: null,
    paperTab: "paper",
    project: isDemo ? DEMO_PROJECT : { name: m("未命名项目"), folder: null },
    academicConfig: null,
    worker: "offline",
    sessions: initialSessions,
    activeSessionId: initialSessions[0]!.id,
    sessionSummaries: {},
    decisions: {},
    paper: isDemo ? DEMO_CHAPTER : null,
    chapters: [],
    activeChapter: null,
    modelsVersion: 0,
    paperEditing: false,
    customAgents: [],
    setCustomAgents(list) {
      registerCustomAgents(list);
      set({ customAgents: list });
    },
    async refreshAgents() {
      if (!window.wordhub) return;
      try {
        const data = await window.wordhub.invoke("settings.models", undefined);
        get().setCustomAgents(customAgentsFromModels(data.agents));
        const agentModelKeys: Record<string, string> = {};
        const agentReasoning: Record<string, string> = {};
        for (const agent of data.agents) {
          agentModelKeys[agent.id] =
            `${agent.model.provider}/${agent.model.id}`;
          agentReasoning[agent.id] = agent.model.reasoning;
        }
        const modelImageSupport: Record<string, boolean> = {};
        for (const provider of data.providers)
          for (const model of provider.models)
            if (typeof model.supportsImages === "boolean")
              modelImageSupport[`${provider.id}/${model.id}`] =
                model.supportsImages;
        set((state) => ({
          agentModelKeys,
          agentReasoning,
          modelImageSupport,
          modelsVersion: state.modelsVersion + 1,
        }));
      } catch {
        // 读取失败时保持现有登记
      }
    },
    setPaperEditing(editing) {
      set({ paperEditing: editing });
    },
    bumpModels() {
      set((state) => ({ modelsVersion: state.modelsVersion + 1 }));
      // 输入框下方的模型标签与图片支持判断也要跟着更新
      void get().refreshAgents();
    },
    facts: [],
    factCollection: null,
    summaries: [],
    finalized: [],
    aliases: [],
    knowledge: [],
    activeRunId: null,
    composer: "",
    composerAttachments: [],
    composerUploading: false,
    composerError: undefined,
    agentModelKeys: {},
    agentReasoning: {},
    modelImageSupport: {},

    setTheme(theme) {
      set({ theme });
      savePrefs(get());
    },
    setReading(reading) {
      set({ reading });
      savePrefs(get());
    },
    setLocale(locale) {
      set({ locale });
      savePrefs(get());
    },
    setView: (view) => set({ view }),
    setSettingsTab: (settingsTab) => set({ settingsTab }),
    openUpdateSettings: () =>
      set({ view: "settings", settingsTab: "appearance" }),
    setPaperTab: (paperTab) => set({ paperTab }),

    async refreshAcademicConfig() {
      const { id: projectId, kind } = get().project;
      if (!projectId || kind !== "academic" || !window.wordhub || get().demo) {
        if (kind !== "academic") set({ academicConfig: null });
        return;
      }
      try {
        const config = await window.wordhub.invoke("academic.getConfig", {
          projectId,
        });
        if (get().project.id !== projectId) return;
        set({ academicConfig: config });
      } catch {
        // 读取失败时保持现状
      }
    },

    async updateAcademicConfig(patch) {
      const { id: projectId, kind } = get().project;
      if (!projectId || kind !== "academic" || !window.wordhub) return;
      const previous = get().academicConfig;
      const updated = await window.wordhub.invoke("academic.setConfig", {
        projectId,
        patch,
      });
      if (get().project.id !== projectId) return;
      set({ academicConfig: updated });
      if (previous?.manuscriptDir !== updated.manuscriptDir) {
        void get().syncChapters();
        void get().refreshAgents();
      }
    },

    async chooseAcademicMount() {
      const { id: projectId, kind } = get().project;
      if (!projectId || kind !== "academic" || !window.wordhub) return false;
      const result = await window.wordhub.invoke("academic.chooseMount", {
        projectId,
      });
      if (result.canceled || !result.config || get().project.id !== projectId)
        return false;
      set({ academicConfig: result.config });
      return true;
    },

    async removeAcademicMount(mountId) {
      const { id: projectId, kind } = get().project;
      if (!projectId || kind !== "academic" || !window.wordhub) return;
      const updated = await window.wordhub.invoke("academic.removeMount", {
        projectId,
        mountId,
      });
      if (get().project.id !== projectId) return;
      set({ academicConfig: updated });
    },

    async chooseAcademicTemplate() {
      const { id: projectId, kind } = get().project;
      if (!projectId || kind !== "academic" || !window.wordhub) return false;
      const result = await window.wordhub.invoke("academic.chooseTemplate", {
        projectId,
      });
      if (result.canceled || !result.config || get().project.id !== projectId)
        return false;
      set({ academicConfig: result.config });
      return true;
    },

    async clearAcademicTemplate() {
      const { id: projectId, kind } = get().project;
      if (!projectId || kind !== "academic" || !window.wordhub) return;
      const updated = await window.wordhub.invoke("academic.clearTemplate", {
        projectId,
      });
      if (get().project.id !== projectId) return;
      set({ academicConfig: updated });
    },

    async refreshFacts() {
      const { id: projectId } = get().project;
      if (!projectId || !window.wordhub || get().demo) return;
      try {
        const result = await window.wordhub.invoke("fact.list", { projectId });
        if (get().project.id !== projectId) return;
        set({
          facts: result.facts,
          summaries: result.summaries,
          finalized: result.finalized,
          aliases: result.aliases ?? [],
          knowledge: result.knowledge ?? [],
        });
      } catch {
        // 下一次事件会再刷新
      }
    },

    async decideFacts(factIds, decision) {
      const projectId = get().project.id;
      if (!projectId || !window.wordhub || !factIds.length) return;
      const ids = new Set(factIds);
      // 先乐观更新，失败再以磁盘（事件日志）为准刷新回来
      set((state) => ({
        facts: state.facts.map((fact) =>
          ids.has(fact.id)
            ? {
                ...fact,
                status: decision === "confirm" ? "confirmed" : "rejected",
              }
            : fact,
        ),
      }));
      try {
        await window.wordhub.invoke("fact.decide", {
          projectId,
          factIds: [...ids],
          decision,
        });
      } catch {
        await get().refreshFacts();
      }
    },

    async refreshFactCollection() {
      const projectId = get().project.id;
      if (!projectId || !window.wordhub) return;
      const factCollection = await window.wordhub
        .invoke("facts.collection", { projectId })
        .catch(() => null);
      if (get().project.id === projectId) set({ factCollection });
    },

    async collectFacts(chapters) {
      const projectId = get().project.id;
      if (!projectId || !window.wordhub) return;
      const factCollection = await window.wordhub.invoke("facts.collect", {
        projectId,
        ...(chapters ? { chapters } : {}),
      });
      if (get().project.id === projectId) set({ factCollection });
    },

    async stopCollectingFacts() {
      const projectId = get().project.id;
      if (!projectId || !window.wordhub) return;
      const factCollection = await window.wordhub.invoke("facts.collect.stop", {
        projectId,
      });
      if (get().project.id === projectId) set({ factCollection });
    },

    async selectChapter(path) {
      await get().syncChapters(path);
    },

    // 以磁盘为准：刷新章节/文稿列表，决定显示哪一篇，必要时重读正文。
    async syncChapters(requested) {
      // 编辑中不被 Agent 写入或“第N章”提示带到别的章节
      const preferred = get().paperEditing ? undefined : requested;
      const { id: projectId } = get().project;
      if (!projectId || !window.wordhub || get().demo) return;
      try {
        const { chapters } = await window.wordhub.invoke("chapter.list", {
          projectId,
        });
        if (get().project.id !== projectId) return;
        const target = pickActiveChapter(
          chapters,
          preferred,
          get().activeChapter,
        );
        set({ chapters, activeChapter: target });
        if (!target) {
          // 没有任何章节文件：不再保留来自磁盘的旧纸面
          if (get().paper?.path) set({ paper: null });
          return;
        }
        const info = chapters.find((chapter) => chapter.path === target);
        if (!needsReload(info, get().paper)) return;
        const file = await window.wordhub.invoke("chapter.read", {
          projectId,
          path: target,
        });
        // 读取期间用户可能又切换了章节
        if (get().activeChapter !== target || get().project.id !== projectId)
          return;
        set({
          paper: paperFromText(file.path, file.content, {
            mtimeMs: file.mtimeMs,
            contentHash: file.contentHash,
          }),
        });
      } catch {
        // 读取失败（文件正在被替换等）时保持当前纸面，下一次变化会再同步
      }
    },

    async watchChapters() {
      const { id: projectId } = get().project;
      if (!projectId || !window.wordhub || get().demo) return;
      await window.wordhub
        .invoke("chapter.watch", { projectId })
        .catch(() => undefined);
      void get().refreshFacts();
      await get().syncChapters();
    },
    setComposer: (composer) => set({ composer }),
    clearComposerError: () => set({ composerError: undefined }),

    async addComposerAttachments(files) {
      const incoming = Array.from(files);
      if (!incoming.length) return;
      const projectId = get().project.id;
      if (get().demo) {
        set({ composerError: m("演示模式不支持添加附件") });
        return;
      }
      if (!projectId || !window.wordhub) {
        set({ composerError: m("请先链接项目文件夹后再添加图片或文件") });
        return;
      }
      if (get().composerUploading) return;
      const slots =
        CHAT_ATTACHMENT_LIMITS.maxCount - get().composerAttachments.length;
      if (slots <= 0) {
        set({
          composerError: m("每条消息最多添加 {n} 个附件", {
            n: CHAT_ATTACHMENT_LIMITS.maxCount,
          }),
        });
        return;
      }
      const batch = incoming.slice(0, slots);
      const errors: string[] = [];
      if (incoming.length > batch.length)
        errors.push(
          m("每条消息最多添加 {max} 个附件，已忽略其余 {n} 个文件", {
            max: CHAT_ATTACHMENT_LIMITS.maxCount,
            n: incoming.length - batch.length,
          }),
        );
      set({ composerUploading: true, composerError: undefined });
      try {
        for (const file of batch) {
          if (get().project.id !== projectId) break;
          try {
            const prepared = await prepareAttachmentFile(file);
            const saved = await window.wordhub.invoke("chat.saveAttachment", {
              projectId,
              name: prepared.name,
              mime: prepared.mime,
              dataBase64: prepared.dataBase64,
            });
            if (get().project.id !== projectId) {
              void window.wordhub
                .invoke("chat.removeAttachment", {
                  projectId,
                  path: saved.path,
                })
                .catch(() => undefined);
              break;
            }
            if (
              get().composerAttachments.length >=
              CHAT_ATTACHMENT_LIMITS.maxCount
            ) {
              void window.wordhub
                .invoke("chat.removeAttachment", {
                  projectId,
                  path: saved.path,
                })
                .catch(() => undefined);
              errors.push(
                m("每条消息最多添加 {n} 个附件", {
                  n: CHAT_ATTACHMENT_LIMITS.maxCount,
                }),
              );
              continue;
            }
            const item: RenderableAttachment =
              saved.kind === "image"
                ? {
                    ...saved,
                    dataUrl: `data:${saved.mime};base64,${prepared.dataBase64}`,
                  }
                : saved;
            set((state) => ({
              composerAttachments: [...state.composerAttachments, item],
            }));
          } catch (error) {
            errors.push(cleanIpcError(error));
          }
        }
      } finally {
        set({
          composerUploading: false,
          composerError: errors.length ? errors.join("；") : undefined,
        });
      }
    },

    async removeComposerAttachment(id) {
      const state = get();
      const target = state.composerAttachments.find(
        (attachment) => attachment.id === id,
      );
      if (!target) return;
      set({
        composerAttachments: state.composerAttachments.filter(
          (attachment) => attachment.id !== id,
        ),
      });
      const projectId = state.project.id;
      if (!projectId || !window.wordhub) return;
      try {
        await window.wordhub.invoke("chat.removeAttachment", {
          projectId,
          path: target.path,
        });
      } catch {
        // 附件文件已被移除时忽略
      }
    },

    mention(agentName) {
      const text = get().composer.replace(/^@\S*\s*/, "");
      set({ composer: `@${agentName} ${text}`, view: "workspace" });
    },

    async newSession() {
      const count = get().sessions.length + 1;
      const session = emptySession(m("新会话 {n}", { n: count }));
      const projectId = get().project.id;
      if (projectId) {
        const created = await window.wordhub?.invoke("session.create", {
          projectId,
          title: session.title,
        });
        if (created?.session) session.id = created.session.id;
      }
      set((state) => ({
        sessions: [...state.sessions, session],
        activeSessionId: session.id,
        view: "workspace",
      }));
    },
    async selectSession(id) {
      const { project, sessions } = get();
      const session = sessions.find((entry) => entry.id === id);
      if (!session) return;
      set({ activeSessionId: id, view: "workspace" });
      if (!session.history || session.history.status === "loading") return;
      const loading = { status: "loading" } as const;
      const update = (expected: Session["history"], patch: Partial<Session>) =>
        set((state) => ({
          sessions: state.sessions.map((entry) =>
            entry.id === id && entry.history === expected
              ? { ...entry, ...patch }
              : entry,
          ),
        }));
      update(session.history, { history: loading });
      try {
        if (!project.id || !window.wordhub) throw new Error(m("项目尚未连接"));
        const chat = await window.wordhub.invoke("chat.list", {
          projectId: project.id,
          sessionId: id,
        });
        update(loading, {
          history: undefined,
          items: restoreItems(chat.items, chat.events),
        });
      } catch {
        update(loading, { history: { status: "failed" } });
      }
    },

    async refreshSessionSummary(sessionId) {
      const { id: projectId } = get().project;
      if (!projectId || !window.wordhub || get().demo) return;
      await summaries.refresh(projectId, sessionId);
    },

    async setSummaryEntry(sessionId, entryId, active) {
      const { id: projectId } = get().project;
      if (!projectId || !window.wordhub) throw new Error(m("项目尚未连接"));
      const updated = await window.wordhub.invoke("session.summary.setEntry", {
        projectId,
        sessionId,
        entryId,
        active,
      });
      summaries.accept(projectId, sessionId, updated);
    },

    async rebuildSessionSummary(sessionId) {
      const { id: projectId } = get().project;
      if (!projectId || !window.wordhub) throw new Error(m("项目尚未连接"));
      const { started } = await window.wordhub.invoke(
        "session.summary.rebuild",
        { projectId, sessionId },
      );
      void summaries.refresh(projectId, sessionId);
      return started;
    },

    async refreshDecisions() {
      const { id: projectId } = get().project;
      if (!projectId || !window.wordhub || get().demo) return;
      await decisions.refresh(projectId);
    },

    async addDecision(input) {
      const { project, activeSessionId: sessionId } = get();
      if (!project.id || !window.wordhub) throw new Error(m("项目尚未连接"));
      const added = await window.wordhub.invoke("decision.add", {
        projectId: project.id,
        sessionId,
        ...input,
      });
      decisions.accept(added.decisions, project.id);
      return added.id;
    },

    async updateDecision(id, patch) {
      const { project, activeSessionId: sessionId } = get();
      if (!project.id || !window.wordhub) throw new Error(m("项目尚未连接"));
      const updated = await window.wordhub.invoke("decision.update", {
        projectId: project.id,
        sessionId,
        id,
        ...patch,
      });
      decisions.accept(updated.decisions, project.id);
    },

    async openProject(target) {
      const result =
        "projectId" in target
          ? await window.wordhub?.invoke("project.switch", target)
          : await window.wordhub?.invoke("workspace.chooseFolder", target);
      const folder = result?.path;
      if (!folder) return false;
      const project = {
        id: result.projectId,
        name:
          "name" in result && typeof result.name === "string"
            ? result.name
            : folder.split(/[\\/]/).pop() || folder,
        folder,
        kind: result.kind,
      };
      setActiveProjectKind(project.kind ?? "novel");
      registerCustomAgents([]);
      if (result.projectId && result.sessionId) {
        const [sessions, chat, academicConfig] = await Promise.all([
          window.wordhub?.invoke("session.list", {
            projectId: result.projectId,
          }),
          window.wordhub?.invoke("chat.list", {
            projectId: result.projectId,
            sessionId: result.sessionId,
          }),
          project.kind === "academic"
            ? window.wordhub
                ?.invoke("academic.getConfig", { projectId: result.projectId })
                .catch(() => null)
            : Promise.resolve(null),
        ]);
        const manuscriptDir =
          academicConfig?.manuscriptDir ?? DEFAULT_MANUSCRIPT_DIR;
        set({
          project,
          academicConfig: academicConfig ?? null,
          sessions: (sessions?.sessions ?? []).map((session) => ({
            id: session.id,
            title: session.title,
            history:
              session.id === result.sessionId
                ? undefined
                : { status: "unloaded" },
            items:
              session.id === result.sessionId
                ? restoreItems(chat?.items, chat?.events)
                : [],
          })),
          activeSessionId: result.sessionId,
          paper:
            latestPaperFromEvents(
              chat?.events ?? [],
              project.kind,
              manuscriptDir,
            ) ?? null,
          paperEditing: false,
          chapters: [],
          activeChapter: null,
          facts: [],
          factCollection: null,
          summaries: [],
          finalized: [],
          aliases: [],
          knowledge: [],
          customAgents: [],
          activeRunId: null,
          composerAttachments: [],
          composerUploading: false,
          composerError: undefined,
        });
        void get().watchChapters();
        void get().refreshFacts();
        void get().refreshAgents();
      } else {
        set({
          project,
          academicConfig: null,
          customAgents: [],
          composerAttachments: [],
          composerUploading: false,
          composerError: undefined,
        });
        void get().refreshAcademicConfig();
        void get().refreshAgents();
      }
      return true;
    },

    async restartWorker() {
      await window.wordhub?.invoke("run.restartWorker", undefined);
    },

    async send(text) {
      const state = get();
      let trimmed = toBackendCommand(text.trim());
      const pending = state.composerAttachments;
      if (
        (!trimmed && pending.length === 0) ||
        state.activeRunId ||
        state.composerUploading ||
        state.sessions.find((s) => s.id === state.activeSessionId)?.history
      )
        return;
      // 开头的 @名字 不认识：可能是刚手写/外部新增了 AGENT.md，先刷新一次再路由
      const mention = /^@(\S+)/u.exec(trimmed)?.[1];
      if (mention && !agentByName(mention)) await get().refreshAgents();
      trimmed = toBackendMentions(trimmed);
      const { agent, body } = routeMessage(trimmed);
      const runId = uid("run");
      const now = Date.now();
      patchItems(state.activeSessionId, (items) => [
        ...items,
        {
          kind: "user",
          id: uid("u"),
          at: now,
          text: trimmed,
          runId,
          ...(pending.length ? { attachments: pending } : {}),
        },
        {
          kind: "agent",
          id: uid("a"),
          at: now,
          agentId: agent.id,
          status: "thinking",
          text: "",
          tools: [],
          runId,
        },
      ]);
      set({
        composer: "",
        composerAttachments: [],
        composerError: undefined,
        activeRunId: runId,
      });
      // 提到“第三章”就把纸面切到那一章
      const mentioned = trimmed
        ? chapterFromPrompt(trimmed, state.chapters)
        : undefined;
      if (mentioned && mentioned !== state.activeChapter)
        void get().selectChapter(mentioned);
      if (!window.wordhub) return;
      const fallbackPrompt = m("请查看并处理这条消息中的附件。");
      const prompt =
        body ||
        (pending.length
          ? trimmed
            ? `${trimmed}\n${fallbackPrompt}`
            : fallbackPrompt
          : trimmed);
      const runAttachments = pending.map(
        ({ id, kind, name, mime, size, path }) => ({
          id,
          kind,
          name,
          mime,
          size,
          path,
        }),
      );
      try {
        const [estimate, budget] = await Promise.all([
          window.wordhub
            .invoke("run.estimate", {
              prompt,
              rawPrompt: trimmed,
              agentId: agent.id,
              projectPath: state.project.folder ?? undefined,
            })
            .catch(() => undefined),
          state.project.id
            ? window.wordhub
                .invoke("project.prefs.get", { projectId: state.project.id })
                .then((prefs) => prefs?.runBudgetUsd)
                .catch(() => undefined)
            : null,
        ]);
        const notice = runEstimateNotice(estimate, budget);
        if (notice)
          patchItems(state.activeSessionId, (items) => [
            ...items,
            {
              kind: "notice",
              id: uid("estimate"),
              at: Date.now(),
              text: notice,
            },
          ]);
        await window.wordhub.invoke("run.start", {
          runId,
          prompt,
          rawPrompt: trimmed,
          agentId: agent.id,
          mentions: trimmed.startsWith("@") ? [agent.id] : [],
          ...(runAttachments.length ? { attachments: runAttachments } : {}),
          projectPath: state.project.folder ?? undefined,
          projectId: state.project.id,
          sessionId: state.activeSessionId,
        });
      } catch (error) {
        patchRun(runId, (item) => ({
          ...item,
          status: "error",
          error: error instanceof Error ? error.message : String(error),
        }));
        set((current) => ({
          activeRunId: null,
          ...(pending.length && current.composerAttachments.length === 0
            ? { composerAttachments: pending }
            : {}),
        }));
      }
    },

    async abort() {
      const runId = get().activeRunId;
      if (runId) await window.wordhub?.invoke("run.abort", { runId });
    },
    async resumeRun(runId) {
      try {
        await window.wordhub?.invoke("run.resume", { runId });
        set({ activeRunId: runId });
      } catch (error) {
        patchItems(get().activeSessionId, (items) => [
          ...items,
          {
            kind: "notice",
            id: uid("resume-error"),
            at: Date.now(),
            text: error instanceof Error ? error.message : String(error),
            tone: "warn",
          },
        ]);
      }
    },

    async resolveApproval(itemId, choice) {
      const item = get()
        .sessions.flatMap((session) => session.items)
        .find(
          (candidate) =>
            candidate.kind === "approval" && candidate.id === itemId,
        );
      if (item?.kind === "approval" && item.runId) {
        if (item.threadId && item.workflowId) {
          await window.wordhub?.invoke("challenge.decide", {
            workflowId: item.workflowId,
            threadId: item.threadId,
            decision: choice === CHOICES.accept ? "accept" : "keep",
          });
          return;
        }
        if (choice === CHOICES.retry) {
          const session = get().sessions.find((candidate) =>
            candidate.items.some(
              (candidateItem) => candidateItem.id === item.id,
            ),
          );
          const index =
            session?.items.findIndex((candidate) => candidate.id === item.id) ??
            -1;
          const previous = index > 0 ? session?.items[index - 1] : undefined;
          if (previous?.kind === "user") await get().send(previous.text);
          return;
        }
        try {
          await window.wordhub?.invoke("run.approve", {
            runId: item.runId,
            approved: choice === CHOICES.approve,
          });
        } catch (error) {
          patchItems(get().activeSessionId, (items) => [
            ...items,
            {
              kind: "notice",
              id: uid("notice"),
              at: Date.now(),
              text: error instanceof Error ? error.message : String(error),
              tone: "warn",
            },
          ]);
        }
      }
    },

    async answerQuestion(item, value) {
      const projectId = get().project.id;
      if (!projectId) return;
      try {
        await window.wordhub?.invoke("intake.answer", {
          projectId,
          sessionId: get().activeSessionId,
          intakeId: item.intakeId,
          questionId: item.questionId,
          value,
        });
      } catch (error) {
        patchItems(get().activeSessionId, (items) => [
          ...items,
          {
            kind: "notice",
            id: uid("intake-error"),
            at: Date.now(),
            text: error instanceof Error ? error.message : String(error),
            tone: "warn",
          },
        ]);
      }
    },

    async confirmIntake(item) {
      const projectId = get().project.id;
      if (!projectId) return;
      try {
        await window.wordhub?.invoke("intake.confirm", {
          projectId,
          sessionId: get().activeSessionId,
          intakeId: item.intakeId,
        });
      } catch (error) {
        patchItems(get().activeSessionId, (items) => [
          ...items,
          {
            kind: "notice",
            id: uid("intake-error"),
            at: Date.now(),
            text: error instanceof Error ? error.message : String(error),
            tone: "warn",
          },
        ]);
      }
    },

    handleEvent(event) {
      if (event.type === "app.update") {
        set({ appUpdate: event.payload as AppUpdateState });
        return;
      }
      if (event.type === "workspace.snapshot") {
        const snapshot = event.payload as WorkspaceSnapshot;
        const project = {
          id: snapshot.projectId,
          name: snapshot.projectName,
          folder: snapshot.linkedFolder,
          kind: snapshot.projectKind,
        };
        setActiveProjectKind(project.kind ?? "novel");
        set((state) => ({
          project,
          academicConfig:
            project.kind === "academic" ? state.academicConfig : null,
          activeSessionId: snapshot.activeSessionId ?? state.activeSessionId,
        }));
        if (snapshot.projectId && snapshot.activeSessionId && window.wordhub) {
          void Promise.all([
            window.wordhub.invoke("session.list", {
              projectId: snapshot.projectId,
            }),
            window.wordhub.invoke("chat.list", {
              projectId: snapshot.projectId,
              sessionId: snapshot.activeSessionId,
            }),
            project.kind === "academic"
              ? window.wordhub
                  .invoke("academic.getConfig", {
                    projectId: snapshot.projectId,
                  })
                  .catch(() => null)
              : Promise.resolve(null),
          ])
            .then(([sessions, chat, academicConfig]) => {
              if (get().project.id !== project.id) return;
              const manuscriptDir =
                academicConfig?.manuscriptDir ?? DEFAULT_MANUSCRIPT_DIR;
              set((state) => ({
                academicConfig: academicConfig ?? null,
                sessions: sessions.sessions.map((session) => ({
                  id: session.id,
                  title: session.title,
                  history:
                    session.id === snapshot.activeSessionId
                      ? undefined
                      : { status: "unloaded" as const },
                  items:
                    session.id === snapshot.activeSessionId
                      ? restoreItems(chat.items, chat.events)
                      : [],
                })),
                paper:
                  latestPaperFromEvents(
                    chat.events,
                    project.kind,
                    manuscriptDir,
                  ) ?? state.paper,
              }));
              void get().refreshAgents();
              return get().watchChapters();
            })
            .catch(() => undefined);
        } else if (project.kind === "academic" && snapshot.projectId) {
          void get().refreshAcademicConfig();
        }
        return;
      }
      if (event.type === "worker.state") {
        const next = (event.payload as { state?: string }).state;
        if (
          next === "offline" ||
          next === "starting" ||
          next === "ready" ||
          next === "busy" ||
          next === "stopped" ||
          next === "crashed"
        ) {
          const previous = get().worker;
          set({ worker: next });
          // 后台进程重启后监听会丢失，回到就绪状态时重新建立
          if (next === "ready" && previous !== "ready" && previous !== "busy")
            void get().watchChapters();
          if (next === "crashed") {
            const runId = get().activeRunId;
            if (runId)
              patchRun(runId, (item) => ({
                ...item,
                status: "error",
                error: m("后台进程意外退出，已准备重启。"),
              }));
            set({ activeRunId: null });
          }
        }
        return;
      }
      if (event.type !== "run.event") return;
      const message = event.payload as RunMessage;
      // 没有 runId，也不属于聊天条目，不走下面的会话定位
      if (message.type === "session.summary") {
        const { projectId, sessionId } = event.payload as SessionSummaryMessage;
        if (sessionId && projectId === get().project.id)
          void get().refreshSessionSummary(sessionId);
        return;
      }
      if (message.type === "decisions.changed") {
        const { projectId } = event.payload as ProjectDecisionsMessage;
        if (projectId === get().project.id) void get().refreshDecisions();
        return;
      }
      if (message.type === "facts.collection") {
        const { projectId, collection } =
          event.payload as FactCollectionMessage;
        if (projectId === get().project.id) {
          set({ factCollection: collection });
          void get().refreshFacts();
        }
        return;
      }
      const runId = message.runId;
      // 早期 run.started 等兼容消息没有 sessionId，优先定位发送时的气泡。
      const sessionId =
        message.sessionId ??
        (runId
          ? get().sessions.find((session) =>
              session.items.some(
                (item) => item.kind === "agent" && item.runId === runId,
              ),
            )?.id
          : undefined) ??
        get().activeSessionId;
      const ctx = {
        set,
        get,
        sessionId,
        patchItems: (update: (items: ChatItem[]) => ChatItem[]) =>
          patchItems(sessionId, update),
        patchRun,
      };
      if (
        handleIntake(ctx, message) ||
        handleApproval(ctx, message) ||
        handleRun(ctx, message) ||
        handleWorkflow(ctx, message)
      )
        return;
      switch (message.type) {
        case "file.updated": {
          const kind = get().project.kind;
          const manuscriptDir =
            get().academicConfig?.manuscriptDir ?? DEFAULT_MANUSCRIPT_DIR;
          if (
            typeof message.path === "string" &&
            typeof message.content === "string" &&
            isActiveDocPath(message.path, kind, manuscriptDir)
          ) {
            // Agent 刚写完的章节/文稿：先用事件内容即时显示，再以磁盘为准对齐
            const path =
              kind === "academic"
                ? normalizeDocumentPath(message.path)
                : normalizeChapterPath(message.path);
            set({
              paper: paperFromText(path, message.content),
              activeChapter: path,
            });
            void get().syncChapters(path);
          }
          break;
        }
        case "fact.proposed":
        case "fact.confirmed":
        case "fact.rejected":
        case "alias.linked":
        case "alias.unlinked":
        case "knowledge.set":
        case "knowledge.cleared":
        case "chapter.summary":
        case "chapter.finalized":
          void get().refreshFacts();
          // 定稿也算整理过；还没读过进度时不必读
          if (message.type === "chapter.finalized" && get().factCollection)
            void get().refreshFactCollection();
          break;
        case "chapters.changed":
          if (message.projectId === get().project.id) {
            void get().syncChapters();
            if (get().factCollection) void get().refreshFactCollection();
          }
          break;
        default:
      }
    },
  };
});
