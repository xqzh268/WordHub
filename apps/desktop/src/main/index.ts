import { replaceFile } from "@wordhub/store";
import { readFileSync } from "node:fs";
import { readFile } from "node:fs/promises";
import {
  app,
  BrowserWindow,
  dialog,
  ipcMain,
  nativeImage,
  nativeTheme,
  shell,
} from "electron";
import path from "node:path";
import fs from "node:fs/promises";
import { fileURLToPath } from "node:url";
import {
  DECISION_KINDS,
  isDocxAttachment,
  type AppEvent,
  type ChatAttachment,
  type CommandPayloads,
  type CommandResults,
  type ProjectKind,
  type ResolvedTheme,
  type ThemePreference,
  type WorkspaceCommand,
  type WorkspaceSnapshot,
} from "@wordhub/contracts";
import { chapterPathLabel } from "@wordhub/novel";
import { PiWorkerHost } from "./pi-worker-host.js";
import {
  inspectAttachmentPreview,
  normalizeRunAttachments,
  removeAttachmentFile,
  saveAttachmentFile,
} from "./attachments.js";
import {
  findEntry,
  importEntries,
  readCcSwitch,
  redactedError,
  scanResult,
} from "./cc-switch.js";
import { ElectronCredentialStore } from "./credentials.js";
import { AppUpdaterService } from "./updater.js";
import { m, resolveLocale, setLocale, t } from "../i18n";

const root = path.resolve(
  process.env.WORDHUB_WORKSPACE_ROOT ??
    path.join(path.dirname(fileURLToPath(import.meta.url)), "../../../../"),
);
app.setName("WordHub");
console.error(`[wordhub-main] loaded ${process.argv.join(" ")}`);
let mainWindow: BrowserWindow | null = null;
let linkedFolder: string | null = null;
let projectName = m("未命名项目");
let projectId: string | undefined;
let projectKind: ProjectKind | undefined;
let activeSessionId: string | undefined;

function sendToRenderer(event: AppEvent): void {
  if (
    mainWindow &&
    !mainWindow.isDestroyed() &&
    !mainWindow.webContents.isDestroyed()
  ) {
    mainWindow.webContents.send("wordhub:event", event);
  }
}

function resolveAppVersion(): string {
  if (app.isPackaged) return app.getVersion();
  let dir = path.dirname(fileURLToPath(import.meta.url));
  for (let i = 0; i < 6; i++) {
    try {
      const raw = readFileSync(path.join(dir, "package.json"), "utf8");
      const parsed = JSON.parse(raw) as { version?: unknown };
      if (typeof parsed.version === "string" && parsed.version.trim()) {
        return parsed.version.trim();
      }
    } catch {
      // 继续向上级目录查找 package.json
    }
    const parent = path.dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  return app.getVersion();
}

const worker = new PiWorkerHost(sendToRenderer);
const credentials = new ElectronCredentialStore();
const updater = new AppUpdaterService({
  currentVersion: resolveAppVersion(),
  isPackaged: app.isPackaged,
  execPath: process.execPath,
  getUserDataDir: () => app.getPath("userData"),
  disableAutoCheck:
    process.env.WORDHUB_MOCK === "1" ||
    process.env.WORDHUB_DEMO === "1" ||
    process.env.WORDHUB_DISABLE_AUTO_UPDATE === "1",
  emit: (state) => {
    sendToRenderer({
      type: "app.update",
      payload: state,
    });
  },
  beforeQuitAndInstall: () => worker.stop(),
  isBusy: () => worker.status === "busy",
  openExternal: (url) => shell.openExternal(url),
});
// 保存的密钥在每次请求前同步给后台进程；各Provider的环境变量由Pi在后台进程里读取。
worker.setCredentialSource(async () => ({
  ...(process.env.WORDHUB_DEEPSEEK_API_KEY
    ? { deepseek: process.env.WORDHUB_DEEPSEEK_API_KEY }
    : {}),
  ...(await credentials.all()),
}));

// 自绘标题栏：窗口控制按钮由系统叠加绘制，颜色需与渲染进程的主题 token 保持一致。
const TITLEBAR_HEIGHT = 44;
const OVERLAY: Record<
  ResolvedTheme,
  { color: string; symbolColor: string; background: string }
> = {
  light: { color: "#F9F6EF", symbolColor: "#4A453D", background: "#F9F6EF" },
  dark: { color: "#171614", symbolColor: "#BEB7AA", background: "#171614" },
};

function applyTheme(
  preference: ThemePreference,
  resolved: ResolvedTheme,
): void {
  nativeTheme.themeSource = preference;
  const tokens = OVERLAY[resolved];
  if (!mainWindow || mainWindow.isDestroyed()) return;
  mainWindow.setBackgroundColor(tokens.background);
  if (process.platform !== "darwin")
    mainWindow.setTitleBarOverlay({
      color: tokens.color,
      symbolColor: tokens.symbolColor,
      height: TITLEBAR_HEIGHT,
    });
}

function snapshot(): WorkspaceSnapshot {
  return {
    projectId,
    projectKind,
    projectName,
    linkedFolder,
    activeSessionId,
    worker: worker.status,
  };
}

type OpenProject = {
  id: string;
  name: string;
  folderPath: string;
  kind: ProjectKind;
  sessionId?: string;
};

function createOrOpenProject(folderPath: string, kind?: ProjectKind) {
  return worker.request<OpenProject>({
    type: "project.create",
    name: path.basename(folderPath),
    folderPath,
    kind,
  });
}

function activateProject(project: OpenProject): void {
  projectId = project.id;
  projectKind = project.kind;
  projectName = project.name;
  linkedFolder = project.folderPath;
  activeSessionId = project.sessionId;
}

function listProviders() {
  return worker.request<CommandResults["settings.providers"]>({
    type: "settings.providers",
    projectPath: linkedFolder ?? undefined,
  });
}

const LATEX_COMMANDS: ReadonlySet<WorkspaceCommand> = new Set([
  "latex.engineStatus",
  "latex.installEngine",
  "latex.cancelInstall",
  "latex.clearCache",
  "latex.files",
  "latex.readFile",
  "latex.writeFile",
  "latex.setMainFile",
  "latex.trustStatus",
  "latex.setTrust",
  "latex.compile",
  "latex.readPdf",
  "latex.exportPdf",
  "latex.syncSourceToPdf",
  "latex.syncPdfToSource",
  "latex.abort",
]);

function assertIds(ids: Record<string, unknown>): void {
  for (const [name, value] of Object.entries(ids))
    if (typeof value !== "string" || !value.trim())
      throw new Error(m("参数无效：{name}", { name }));
}

function registerIpc(): void {
  ipcMain.handle(
    "wordhub:invoke",
    async (
      _event,
      request: { command: WorkspaceCommand; payload: unknown },
    ) => {
      const command = request.command;
      if (command === "workspace.getSnapshot")
        return snapshot() as CommandResults["workspace.getSnapshot"];
      if (command === "workspace.chooseFolder") {
        const payload =
          request.payload as CommandPayloads["workspace.chooseFolder"];
        const result = await dialog.showOpenDialog({
          properties: ["openDirectory", "createDirectory"],
        });
        const folder = result.filePaths[0];
        if (result.canceled || !folder) return { path: null };
        const registry = await worker.request<
          CommandResults["project.listRecent"]
        >({ type: "project.listRecent" });
        const existing = registry.projects.find(
          (p) => path.relative(p.folderPath, folder) === "",
        );
        const descriptor = await fs
          .readFile(path.join(folder, ".wordhub/project.json"), "utf8")
          .then((t) => JSON.parse(t))
          .catch(() => null);
        const oldKind =
          existing?.kind ??
          (descriptor?.projectId ? (descriptor.kind ?? "novel") : undefined);
        const requested = payload?.kind;
        let change = false;
        if (oldKind && requested && oldKind !== requested) {
          const label = (k: ProjectKind) =>
            k === "academic" ? t("学术写作") : t("小说写作");
          const { response } = await dialog.showMessageBox({
            type: "question",
            title: t("项目类型冲突"),
            message: t("{name} 已是{kind}项目", {
              name: existing?.name ?? path.basename(folder),
              kind: label(oldKind),
            }),
            detail: t(
              "{folder}\n切换类型将更换工作台和 Agent，保留文件及会话。",
              { folder },
            ),
            buttons: [
              t("改为{kind}", { kind: label(requested) }),
              t("按原类型打开"),
              t("取消"),
            ],
            defaultId: 2,
            cancelId: 2,
          });
          if (response === 2) return { path: null };
          change = response === 0;
        }
        const opened = await createOrOpenProject(folder, requested);
        if (change && requested) {
          await worker.request({
            type: "project.manage",
            change: {
              action: "edit",
              id: opened.id,
              name: opened.name,
              kind: requested,
            },
          });
          opened.kind = requested;
        }
        activateProject(opened);
        return {
          name: opened.name,
          path: linkedFolder,
          projectId,
          kind: projectKind,
          sessionId: activeSessionId,
        } as CommandResults["workspace.chooseFolder"];
      }
      if (command === "project.manage") {
        const change = request.payload as CommandPayloads["project.manage"];
        const result = await worker.request<CommandResults["project.manage"]>({
          type: "project.manage",
          change,
        });
        if (change.action === "remove" && change.id === projectId) {
          linkedFolder = null;
          projectId = undefined;
          activeSessionId = undefined;
          projectKind = undefined;
          projectName = m("未命名项目");
        }
        if (change.action === "edit" && change.id === projectId) {
          projectKind = change.kind;
          projectName = change.name.trim();
        }
        return result;
      }
      if (command === "project.switch") {
        const { projectId: id } =
          request.payload as CommandPayloads["project.switch"];
        const project = await worker.request<
          OpenProject & { sessionId: string }
        >({ type: "project.switch", projectId: id });
        activateProject(project);
        return {
          projectId: project.id,
          name: project.name,
          path: project.folderPath,
          kind: project.kind,
          sessionId: project.sessionId,
        } satisfies CommandResults["project.switch"];
      }
      if (command === "project.listRecent")
        return await worker.request<CommandResults["project.listRecent"]>({
          type: "project.listRecent",
        });
      if (command === "session.list") {
        const payload = request.payload as CommandPayloads["session.list"];
        return await worker.request<CommandResults["session.list"]>({
          type: "session.list",
          projectId: payload.projectId,
        });
      }
      if (command === "session.create") {
        const payload = request.payload as CommandPayloads["session.create"];
        const result = await worker.request<CommandResults["session.create"]>({
          type: "session.create",
          projectId: payload.projectId,
          title: payload.title,
          sessionId: payload.sessionId,
        });
        activeSessionId = result.session.id;
        return result;
      }
      if (command === "session.rename") {
        const payload = request.payload as CommandPayloads["session.rename"];
        return await worker.request<CommandResults["session.rename"]>({
          type: "session.rename",
          projectId: payload.projectId,
          sessionId: payload.sessionId,
          title: payload.title,
        });
      }
      if (command === "session.summary") {
        const { projectId, sessionId } =
          request.payload as CommandPayloads["session.summary"];
        assertIds({ projectId, sessionId });
        return await worker.request<CommandResults["session.summary"]>({
          type: "session.summary",
          projectId,
          sessionId,
        });
      }
      if (command === "session.summary.rebuild") {
        const { projectId, sessionId } =
          request.payload as CommandPayloads["session.summary.rebuild"];
        assertIds({ projectId, sessionId });
        return await worker.request<CommandResults["session.summary.rebuild"]>({
          type: "session.summary.rebuild",
          projectId,
          sessionId,
          mode: process.env.WORDHUB_MOCK === "1" ? "mock" : "live",
        });
      }
      if (command === "session.summary.setEntry") {
        const { projectId, sessionId, entryId, active } =
          request.payload as CommandPayloads["session.summary.setEntry"];
        assertIds({ projectId, sessionId, entryId });
        if (typeof active !== "boolean")
          throw new Error(m("参数无效：{name}", { name: "active" }));
        return await worker.request<CommandResults["session.summary.setEntry"]>(
          {
            type: "session.summary.setEntry",
            projectId,
            sessionId,
            entryId,
            active,
          },
        );
      }
      if (command === "session.summary.source") {
        const { projectId, sessionId, runId } =
          request.payload as CommandPayloads["session.summary.source"];
        assertIds({ projectId, sessionId, runId });
        return await worker.request<CommandResults["session.summary.source"]>({
          type: "session.summary.source",
          projectId,
          sessionId,
          runId,
        });
      }
      if (command === "decision.list") {
        const { projectId } =
          request.payload as CommandPayloads["decision.list"];
        assertIds({ projectId });
        return await worker.request<CommandResults["decision.list"]>({
          type: "decision.list",
          projectId,
        });
      }
      if (command === "decision.add") {
        const { projectId, sessionId, kind, text, source } =
          request.payload as CommandPayloads["decision.add"];
        assertIds({ projectId, sessionId, text });
        if (!DECISION_KINDS.includes(kind))
          throw new Error(m("参数无效：{name}", { name: "kind" }));
        if (source !== undefined) {
          assertIds({ runId: source?.runId });
          if (source.entryId !== undefined)
            assertIds({ entryId: source.entryId });
        }
        return await worker.request<CommandResults["decision.add"]>({
          type: "decision.add",
          projectId,
          sessionId,
          kind,
          text,
          ...(source
            ? { source: { runId: source.runId, entryId: source.entryId } }
            : {}),
        });
      }
      if (command === "decision.update") {
        const { projectId, sessionId, id, text, kind, status } =
          request.payload as CommandPayloads["decision.update"];
        assertIds({ projectId, sessionId, id });
        if (text !== undefined) assertIds({ text });
        if (kind !== undefined && !DECISION_KINDS.includes(kind))
          throw new Error(m("参数无效：{name}", { name: "kind" }));
        if (status !== undefined && status !== "active" && status !== "retired")
          throw new Error(m("参数无效：{name}", { name: "status" }));
        return await worker.request<CommandResults["decision.update"]>({
          type: "decision.update",
          projectId,
          sessionId,
          id,
          text,
          kind,
          status,
        });
      }
      if (command === "chat.list") {
        const payload = request.payload as CommandPayloads["chat.list"];
        return await worker.request<CommandResults["chat.list"]>({
          type: "chat.list",
          projectId: payload.projectId,
          sessionId: payload.sessionId,
        });
      }
      if (
        command === "chat.saveAttachment" ||
        command === "chat.readAttachment" ||
        command === "chat.removeAttachment"
      ) {
        const payload = request.payload as
          | CommandPayloads["chat.saveAttachment"]
          | CommandPayloads["chat.readAttachment"]
          | CommandPayloads["chat.removeAttachment"];
        if (!linkedFolder) throw new Error(m("请先链接项目文件夹后再添加附件"));
        if (!projectId || payload.projectId !== projectId)
          throw new Error(m("当前项目已切换，请重试"));
        if (command === "chat.saveAttachment") {
          const input = payload as CommandPayloads["chat.saveAttachment"];
          return await saveAttachmentFile(linkedFolder, {
            name: input.name,
            mime: input.mime,
            dataBase64: input.dataBase64,
          });
        }
        if (command === "chat.removeAttachment") {
          const input = payload as CommandPayloads["chat.removeAttachment"];
          return {
            removed: await removeAttachmentFile(linkedFolder, input.path),
          } satisfies CommandResults["chat.removeAttachment"];
        }
        const input = payload as CommandPayloads["chat.readAttachment"];
        const preview = await inspectAttachmentPreview(
          linkedFolder,
          input.path,
        );
        if (
          preview.preview === "unsupported" &&
          isDocxAttachment(input.path, preview.mime)
        ) {
          try {
            const extracted = await worker.request<{
              text: string;
              truncated?: boolean;
            }>({
              type: "attachment.extract",
              folder: linkedFolder,
              path: input.path,
            });
            return {
              preview: "text",
              kind: "file",
              mime: preview.mime,
              text: extracted.text,
              truncated: extracted.truncated,
            } satisfies CommandResults["chat.readAttachment"];
          } catch (error) {
            return {
              preview: "unsupported",
              kind: "file",
              mime: preview.mime,
              note: m("无法提取 DOCX 正文：{reason}", {
                reason: error instanceof Error ? error.message : String(error),
              }),
            } satisfies CommandResults["chat.readAttachment"];
          }
        }
        return preview satisfies CommandResults["chat.readAttachment"];
      }
      if (
        command === "chapter.list" ||
        command === "chapter.read" ||
        command === "chapter.write" ||
        command === "chapter.undo" ||
        command === "chapter.revisions" ||
        command === "chapter.watch"
      ) {
        const payload = request.payload as {
          projectId: string;
          path?: string;
          content?: string;
          expectedHash?: string | null;
          sessionId?: string;
        };
        return await worker.request({
          type: command,
          projectId: payload.projectId,
          ...(command !== "chapter.list" && command !== "chapter.watch"
            ? { path: payload.path }
            : {}),
          ...(command === "chapter.write"
            ? {
                folderPath: linkedFolder ?? "",
                content: payload.content,
                expectedHash: payload.expectedHash,
                sessionId: payload.sessionId ?? activeSessionId,
              }
            : {}),
          ...(command === "chapter.undo"
            ? {
                folderPath: linkedFolder ?? "",
                sessionId: payload.sessionId ?? activeSessionId,
              }
            : {}),
        });
      }
      if (command === "agent.catalog")
        return await worker.request<CommandResults["agent.catalog"]>({
          type: "agent.catalog",
          projectPath: linkedFolder ?? undefined,
        });
      if (
        command === "agent.get" ||
        command === "agent.save" ||
        command === "agent.delete"
      ) {
        if (!linkedFolder)
          throw new Error(m("请先链接写作文件夹，自建 Agent 保存在项目里"));
        const payload = request.payload as
          | CommandPayloads["agent.get"]
          | CommandPayloads["agent.save"]
          | CommandPayloads["agent.delete"];
        return await worker.request({
          type: command,
          projectPath: linkedFolder,
          ...payload,
        });
      }
      if (command.startsWith("reference.")) {
        if (!linkedFolder)
          throw new Error(m("请先链接写作文件夹：参考库保存在项目里"));
        if (command === "reference.import") {
          // 文件路径只来自系统对话框，渲染端不能指定
          const choice = await dialog.showOpenDialog({
            title: t("导入参考资料"),
            properties: ["openFile", "multiSelections"],
            filters: [
              {
                name: t("参考资料（TXT、Markdown、EPUB、DOCX、PDF）"),
                extensions: ["txt", "md", "markdown", "epub", "docx", "pdf"],
              },
            ],
          });
          if (choice.canceled || choice.filePaths.length === 0)
            return {
              canceled: true,
              imported: [],
              failed: [],
            } as CommandResults["reference.import"];
          return await worker.request<CommandResults["reference.import"]>({
            type: "reference.import",
            folder: linkedFolder,
            files: choice.filePaths,
          });
        }
        if (command === "reference.cover") {
          // 封面在主进程里缩成小缩略图再给界面，不把几 MB 的原图送进渲染端
          const referenceId = String(
            (request.payload as { referenceId?: string })?.referenceId ?? "",
          );
          const located = await worker.request<{
            path: string;
            mime: string;
          } | null>({
            type: "reference.coverFile",
            folder: linkedFolder,
            referenceId,
          });
          const none = { dataUrl: null } as CommandResults["reference.cover"];
          if (!located) return none;
          try {
            const image = nativeImage.createFromBuffer(
              await readFile(located.path),
            );
            if (image.isEmpty()) return none;
            const small = image.resize({ height: 360, quality: "good" });
            return {
              dataUrl: `data:image/jpeg;base64,${small.toJPEG(82).toString("base64")}`,
            } as CommandResults["reference.cover"];
          } catch {
            return none;
          }
        }
        const payload = (request.payload ?? {}) as Record<string, unknown>;
        // 渲染端的载荷先展开，folder / type / projectId 由主进程最后写入，不能被覆盖
        return await worker.request({
          ...payload,
          type: command,
          folder: linkedFolder,
          ...(command === "reference.addStyleSample" ||
          command === "reference.removeStyleSample"
            ? { projectId, sessionId: activeSessionId }
            : {}),
        });
      }
      if (command === "export.fonts")
        return await worker.request<CommandResults["export.fonts"]>({
          type: "export.fonts",
        });
      if (command === "export.run") {
        const payload = request.payload as CommandPayloads["export.run"];
        if (!linkedFolder) throw new Error(m("请先链接写作文件夹"));
        const extension = payload.format === "docx" ? "docx" : "txt";
        const baseName =
          payload.scope === "chapter" && payload.chapterPath
            ? chapterPathLabel(path.basename(payload.chapterPath))
            : projectName;
        const choice = await dialog.showSaveDialog({
          defaultPath: path.join(linkedFolder, `${baseName}.${extension}`),
          filters: [
            payload.format === "docx"
              ? { name: t("Word 文档"), extensions: ["docx"] }
              : { name: t("文本文件"), extensions: ["txt"] },
          ],
        });
        if (choice.canceled || !choice.filePath)
          return { canceled: true } as CommandResults["export.run"];
        const done = await worker.request<{
          path: string;
          bytes: number;
          chapters: number;
        }>({
          type: "export.run",
          folder: linkedFolder,
          projectId,
          scope: payload.scope,
          chapterPath: payload.chapterPath,
          format: payload.format,
          outPath: choice.filePath,
          bookTitle: projectName,
          docx: {
            fonts: payload.fonts,
            bodySizePt: payload.bodySizePt,
            lineSpacing: payload.lineSpacing,
          },
        });
        return { canceled: false, ...done } as CommandResults["export.run"];
      }
      if (command === "project.prefs.get") {
        const payload = request.payload as CommandPayloads["project.prefs.get"];
        return await worker.request<CommandResults["project.prefs.get"]>({
          type: "project.prefs.get",
          projectId: payload.projectId,
        });
      }
      if (command === "project.prefs.set") {
        const payload = request.payload as CommandPayloads["project.prefs.set"];
        return await worker.request<CommandResults["project.prefs.set"]>({
          type: "project.prefs.set",
          ...payload,
        });
      }
      if (command === "fact.list") {
        const payload = request.payload as CommandPayloads["fact.list"];
        return await worker.request<CommandResults["fact.list"]>({
          type: "fact.list",
          projectId: payload.projectId,
        });
      }
      if (command === "graph.interview") {
        const payload = request.payload as CommandPayloads["graph.interview"];
        return await worker.request<CommandResults["graph.interview"]>({
          type: "graph.interview",
          ...payload,
          runMode: process.env.WORDHUB_MOCK === "1" ? "mock" : "live",
        });
      }
      if (command === "graph.simulateEstimate") {
        const payload =
          request.payload as CommandPayloads["graph.simulateEstimate"];
        return await worker.request<CommandResults["graph.simulateEstimate"]>({
          type: "graph.simulateEstimate",
          ...payload,
          runMode: process.env.WORDHUB_MOCK === "1" ? "mock" : "live",
        });
      }
      if (command === "graph.simulateStep") {
        const payload =
          request.payload as CommandPayloads["graph.simulateStep"];
        return await worker.request<CommandResults["graph.simulateStep"]>({
          type: "graph.simulateStep",
          ...payload,
          runMode: process.env.WORDHUB_MOCK === "1" ? "mock" : "live",
        });
      }
      if (command === "graph.simulateReport") {
        const payload =
          request.payload as CommandPayloads["graph.simulateReport"];
        return await worker.request<CommandResults["graph.simulateReport"]>({
          type: "graph.simulateReport",
          ...payload,
          runMode: process.env.WORDHUB_MOCK === "1" ? "mock" : "live",
        });
      }
      if (command === "graph.simulateSave") {
        const payload =
          request.payload as CommandPayloads["graph.simulateSave"];
        return await worker.request<CommandResults["graph.simulateSave"]>({
          type: "graph.simulateSave",
          ...payload,
          runMode: process.env.WORDHUB_MOCK === "1" ? "mock" : "live",
        });
      }
      if (command === "graph.aliasLink") {
        const payload = request.payload as CommandPayloads["graph.aliasLink"];
        return await worker.request<CommandResults["graph.aliasLink"]>({
          type: "graph.aliasLink",
          ...payload,
        });
      }
      if (command === "graph.aliasUnlink") {
        const payload = request.payload as CommandPayloads["graph.aliasUnlink"];
        return await worker.request<CommandResults["graph.aliasUnlink"]>({
          type: "graph.aliasUnlink",
          ...payload,
        });
      }
      if (command === "graph.knowledgeSet") {
        const payload =
          request.payload as CommandPayloads["graph.knowledgeSet"];
        return await worker.request<CommandResults["graph.knowledgeSet"]>({
          type: "graph.knowledgeSet",
          ...payload,
        });
      }
      if (command === "graph.knowledgeClear") {
        const payload =
          request.payload as CommandPayloads["graph.knowledgeClear"];
        return await worker.request<CommandResults["graph.knowledgeClear"]>({
          type: "graph.knowledgeClear",
          ...payload,
        });
      }
      if (command === "graph.interviewSave") {
        const payload =
          request.payload as CommandPayloads["graph.interviewSave"];
        return await worker.request<CommandResults["graph.interviewSave"]>({
          type: "graph.interviewSave",
          ...payload,
        });
      }
      if (command === "fact.decide") {
        const payload = request.payload as CommandPayloads["fact.decide"];
        return await worker.request<CommandResults["fact.decide"]>({
          type: "fact.decide",
          projectId: payload.projectId,
          factIds: payload.factIds,
          decision: payload.decision,
        });
      }
      if (command === "facts.collection") {
        const { projectId } =
          request.payload as CommandPayloads["facts.collection"];
        assertIds({ projectId });
        return await worker.request<CommandResults["facts.collection"]>({
          type: "facts.collection",
          projectId,
        });
      }
      if (command === "facts.collect") {
        const { projectId, chapters } =
          request.payload as CommandPayloads["facts.collect"];
        assertIds({ projectId });
        return await worker.request<CommandResults["facts.collect"]>({
          type: "facts.collect",
          projectId,
          chapters,
          mode: process.env.WORDHUB_MOCK === "1" ? "mock" : "live",
        });
      }
      if (command === "facts.collect.stop") {
        const { projectId } =
          request.payload as CommandPayloads["facts.collect.stop"];
        assertIds({ projectId });
        return await worker.request<CommandResults["facts.collect.stop"]>({
          type: "facts.collect.stop",
          projectId,
        });
      }
      if (command === "run.start") {
        const payload = request.payload as CommandPayloads["run.start"];
        const runId = payload.runId ?? `run_${Date.now().toString(36)}`;
        if (!projectId && (payload.projectPath ?? linkedFolder)) {
          const folder = payload.projectPath ?? linkedFolder!;
          const project = await createOrOpenProject(folder);
          activateProject(project);
        }
        const root = payload.projectPath ?? linkedFolder ?? undefined;
        const attachments: ChatAttachment[] =
          payload.attachments !== undefined
            ? await normalizeRunAttachments(root, payload.attachments)
            : [];
        const sessionId = payload.sessionId ?? activeSessionId;
        worker.run({
          runId,
          prompt: payload.prompt,
          rawPrompt: payload.rawPrompt,
          agentId: payload.agentId,
          mentions: payload.mentions,
          mode: process.env.WORDHUB_MOCK === "1" ? "mock" : "live",
          projectPath: payload.projectPath ?? linkedFolder ?? undefined,
          projectId: payload.projectId ?? projectId,
          sessionId,
          ...(attachments.length ? { attachments } : {}),
        });
        return { runId, projectId, sessionId } as CommandResults["run.start"];
      }
      if (command === "run.estimate") {
        const payload = request.payload as CommandPayloads["run.estimate"];
        return await worker.request<CommandResults["run.estimate"]>({
          type: "run.estimate",
          prompt: payload.prompt,
          rawPrompt: payload.rawPrompt,
          agentId: payload.agentId,
          projectPath: payload.projectPath ?? linkedFolder ?? undefined,
          workflow: payload.workflow,
        });
      }
      if (command === "run.abort") {
        const payload = request.payload as CommandPayloads["run.abort"];
        worker.abort(payload.runId);
        return {
          runId: payload.runId,
          aborted: true,
        } as CommandResults["run.abort"];
      }
      if (command === "run.resume") {
        const payload = request.payload as CommandPayloads["run.resume"];
        return await worker.request<CommandResults["run.resume"]>({
          type: "run.resume",
          runId: payload.runId,
        });
      }
      if (command === "run.approve") {
        const payload = request.payload as CommandPayloads["run.approve"];
        return await worker.request<CommandResults["run.approve"]>({
          type: "run.approve",
          runId: payload.runId,
          approved: payload.approved,
        });
      }
      if (command === "challenge.decide") {
        const payload = request.payload as CommandPayloads["challenge.decide"];
        return await worker.request<CommandResults["challenge.decide"]>({
          type: "challenge.decide",
          workflowId: payload.workflowId,
          threadId: payload.threadId,
          decision: payload.decision,
        });
      }
      if (command === "intake.answer") {
        const payload = request.payload as CommandPayloads["intake.answer"];
        return await worker.request<CommandResults["intake.answer"]>({
          type: "intake.answer",
          projectId: payload.projectId,
          sessionId: payload.sessionId,
          intakeId: payload.intakeId,
          questionId: payload.questionId,
          value: payload.value,
          mode: process.env.WORDHUB_MOCK === "1" ? "mock" : "live",
        });
      }
      if (command === "intake.confirm") {
        const payload = request.payload as CommandPayloads["intake.confirm"];
        return await worker.request<CommandResults["intake.confirm"]>({
          type: "intake.confirm",
          projectId: payload.projectId,
          sessionId: payload.sessionId,
          intakeId: payload.intakeId,
          mode: process.env.WORDHUB_MOCK === "1" ? "mock" : "live",
        });
      }
      if (command === "settings.credentialStatus") {
        return {
          encryptionAvailable: credentials.encryptionAvailable(),
          saved: await credentials.savedProviders(),
        } as CommandResults["settings.credentialStatus"];
      }
      if (command === "settings.setCredential") {
        const payload =
          request.payload as CommandPayloads["settings.setCredential"];
        if (!payload.secret.trim()) throw new Error(m("密钥不能为空"));
        await credentials.set(payload.provider, payload.secret.trim());
        return { saved: true } as CommandResults["settings.setCredential"];
      }
      if (command === "settings.deleteCredential") {
        const payload =
          request.payload as CommandPayloads["settings.deleteCredential"];
        await credentials.delete(payload.provider);
        return { deleted: true } as CommandResults["settings.deleteCredential"];
      }
      if (command === "settings.providers") {
        return await listProviders();
      }
      if (command === "settings.addProvider") {
        const payload =
          request.payload as CommandPayloads["settings.addProvider"];
        return await worker.request<CommandResults["settings.addProvider"]>({
          type: "settings.addProvider",
          preset: payload.preset,
          custom: payload.custom,
          replace: payload.replace,
        });
      }
      if (command === "settings.updateProvider") {
        const payload =
          request.payload as CommandPayloads["settings.updateProvider"];
        return await worker.request<CommandResults["settings.updateProvider"]>({
          type: "settings.updateProvider",
          projectPath: linkedFolder ?? undefined,
          id: payload.id,
          baseUrl: payload.baseUrl,
          extraModels: payload.extraModels,
          visibleModels: payload.visibleModels,
          pinnedModels: payload.pinnedModels,
        });
      }
      if (command === "settings.removeProvider") {
        const payload =
          request.payload as CommandPayloads["settings.removeProvider"];
        return await worker.request<CommandResults["settings.removeProvider"]>({
          type: "settings.removeProvider",
          id: payload.id,
          projectPath: linkedFolder ?? undefined,
        });
      }
      if (command === "settings.setProviderEnabled") {
        const payload =
          request.payload as CommandPayloads["settings.setProviderEnabled"];
        return await worker.request<
          CommandResults["settings.setProviderEnabled"]
        >({
          type: "settings.setProviderEnabled",
          id: payload.id,
          enabled: payload.enabled,
          projectPath: linkedFolder ?? undefined,
        });
      }
      if (command === "settings.fetchModels") {
        const payload =
          request.payload as CommandPayloads["settings.fetchModels"];
        // 未在表单里填密钥时，用主进程里已加密保存的密钥。
        const apiKey =
          payload.apiKey?.trim() ||
          (payload.provider
            ? await credentials.get(payload.provider).catch(() => undefined)
            : undefined);
        return await worker.request<CommandResults["settings.fetchModels"]>({
          type: "settings.fetchModels",
          baseUrl: payload.baseUrl,
          api: payload.api,
          provider: payload.provider,
          apiKey,
        });
      }
      if (command === "settings.probeEndpoint") {
        const payload =
          request.payload as CommandPayloads["settings.probeEndpoint"];
        const apiKey =
          payload.apiKey?.trim() ||
          (payload.provider
            ? await credentials.get(payload.provider).catch(() => undefined)
            : undefined);
        return await worker.request<CommandResults["settings.probeEndpoint"]>({
          type: "settings.probeEndpoint",
          baseUrl: payload.baseUrl,
          model: payload.model,
          provider: payload.provider,
          apiKey,
        });
      }
      if (command === "settings.detectContextWindow") {
        const payload =
          request.payload as CommandPayloads["settings.detectContextWindow"];
        if (typeof payload.model !== "string" || !payload.model.trim())
          throw new Error(m("请先填写要检测的模型ID"));
        const savedApiKey = payload.provider
          ? await credentials.get(payload.provider).catch(() => undefined)
          : undefined;
        return await worker.request<
          CommandResults["settings.detectContextWindow"]
        >({
          type: "settings.detectContextWindow",
          model: payload.model,
          baseUrl: payload.baseUrl,
          api: payload.api,
          provider: payload.provider,
          apiKey: payload.apiKey,
          savedApiKey,
        });
      }
      if (command === "settings.setModelContext") {
        const payload =
          request.payload as CommandPayloads["settings.setModelContext"];
        if (
          payload.contextWindow !== null &&
          !Number.isInteger(payload.contextWindow)
        )
          throw new Error(m("上下文长度必须是整数"));
        return await worker.request<CommandResults["settings.setModelContext"]>(
          {
            type: "settings.setModelContext",
            provider: payload.provider,
            model: payload.model,
            contextWindow: payload.contextWindow,
            source: payload.source,
          },
        );
      }
      if (command === "settings.providerBalance") {
        const payload =
          request.payload as CommandPayloads["settings.providerBalance"];
        // 已保存的密钥会在请求前同步给后台进程，这里不用再带。
        return await worker.request<CommandResults["settings.providerBalance"]>(
          {
            type: "settings.providerBalance",
            provider: payload.provider,
            projectPath: linkedFolder ?? undefined,
          },
        );
      }
      if (command === "settings.scanCcSwitch")
        return scanResult(readCcSwitch(), await listProviders());
      if (command === "settings.ccSwitchModels") {
        const payload =
          request.payload as CommandPayloads["settings.ccSwitchModels"];
        const { candidate, secret } = findEntry(readCcSwitch(), payload.key);
        try {
          return await worker.request<
            CommandResults["settings.ccSwitchModels"]
          >({
            type: "settings.fetchModels",
            baseUrl: candidate.baseUrl,
            api: candidate.api,
            apiKey: secret,
          });
        } catch (error) {
          throw redactedError(error, secret);
        }
      }
      if (command === "settings.importCcSwitch") {
        const payload =
          request.payload as CommandPayloads["settings.importCcSwitch"];
        return await importEntries(readCcSwitch(), payload.items, {
          encryptionAvailable: () => credentials.encryptionAvailable(),
          providers: listProviders,
          addProvider: (custom, replace) =>
            worker.request({ type: "settings.addProvider", custom, replace }),
          removeProvider: (id) =>
            worker.request({
              type: "settings.removeProvider",
              id,
              projectPath: linkedFolder ?? undefined,
            }),
          setSecret: (provider, secret) => credentials.set(provider, secret),
        });
      }
      if (command === "settings.models") {
        return await worker.request<CommandResults["settings.models"]>({
          type: "settings.models",
          projectPath: linkedFolder ?? undefined,
        });
      }
      if (command === "settings.setAgentModel") {
        const payload =
          request.payload as CommandPayloads["settings.setAgentModel"];
        return await worker.request<CommandResults["settings.setAgentModel"]>({
          type: "settings.setAgentModel",
          projectPath: linkedFolder ?? undefined,
          agentId: payload.agentId,
          model: payload.model as {
            provider: string;
            id: string;
            reasoning:
              | "off"
              | "minimal"
              | "low"
              | "medium"
              | "high"
              | "xhigh"
              | "max";
          },
        });
      }
      if (command === "settings.resetAgentModel") {
        const payload = request.payload as
          | CommandPayloads["settings.resetAgentModel"]
          | undefined;
        return await worker.request<CommandResults["settings.resetAgentModel"]>(
          {
            type: "settings.resetAgentModel",
            projectPath: linkedFolder ?? undefined,
            agentId: payload?.agentId,
          },
        );
      }
      if (command === "settings.testConnection") {
        const payload =
          request.payload as CommandPayloads["settings.testConnection"];
        return await worker.request<CommandResults["settings.testConnection"]>({
          type: "settings.testConnection",
          provider: payload.provider,
          model: payload.model,
          projectPath: linkedFolder ?? undefined,
        });
      }
      if (LATEX_COMMANDS.has(command)) {
        const payload = (request.payload ?? {}) as Record<string, unknown>;
        if (
          [
            "latex.readPdf",
            "latex.syncSourceToPdf",
            "latex.syncPdfToSource",
          ].includes(command) &&
          (typeof payload.projectId !== "string" ||
            payload.projectId !== projectId)
        )
          throw new Error(m("只能读取当前活动项目的 PDF 预览"));
        if (command === "latex.exportPdf") {
          if (
            typeof payload.projectId !== "string" ||
            payload.projectId !== projectId
          )
            throw new Error(m("只能导出当前活动项目的 PDF"));
          const preview = await worker.request<CommandResults["latex.readPdf"]>(
            { type: "latex.readPdf", projectId: payload.projectId },
          );
          if (preview.status !== "ready")
            throw new Error(
              preview.status === "unavailable"
                ? preview.message
                : m("LaTeX 项目尚无可导出的 PDF"),
            );
          if (preview.stale || payload.revision !== preview.revision)
            throw new Error(m("当前 PDF 对应的源码已变化，请重新编译后再导出"));
          const choice = await dialog.showSaveDialog({
            title: t("导出论文 PDF"),
            defaultPath: `${path.basename(preview.mainFile, path.extname(preview.mainFile))}.pdf`,
            filters: [{ name: t("PDF 文档"), extensions: ["pdf"] }],
          });
          if (choice.canceled || !choice.filePath)
            return { canceled: true } as CommandResults["latex.exportPdf"];
          const outputPath =
            path.extname(choice.filePath).toLowerCase() === ".pdf"
              ? choice.filePath
              : `${choice.filePath}.pdf`;
          const config = await worker.request<
            CommandResults["academic.getConfig"]
          >({ type: "academic.getConfig", projectId: payload.projectId });
          const parent = await fs.realpath(path.dirname(outputPath));
          for (const mount of config.mounts) {
            const relative = path.relative(
              await fs.realpath(mount.path).catch(() => mount.path),
              parent,
            );
            if (
              !path.isAbsolute(relative) &&
              relative !== ".." &&
              !relative.startsWith(".." + path.sep)
            )
              throw new Error(m("不能导出到只读挂载目录"));
          }
          const current = await worker.request<CommandResults["latex.readPdf"]>(
            { type: "latex.readPdf", projectId: payload.projectId },
          );
          const files = await worker.request<CommandResults["latex.files"]>({
            type: "latex.files",
            projectId: payload.projectId,
          });
          if (
            projectId !== payload.projectId ||
            current.status !== "ready" ||
            current.stale ||
            current.revision !== preview.revision ||
            files.mainFile !== preview.mainFile
          )
            throw new Error(m("项目或源码已变化，请重新编译后导出"));
          const temporaryPath = `${outputPath}.${Date.now()}.tmp`;
          await fs.writeFile(temporaryPath, Buffer.from(current.data), {
            flag: "wx",
          });
          try {
            await replaceFile(temporaryPath, outputPath);
          } finally {
            await fs.rm(temporaryPath, { force: true });
          }
          return {
            canceled: false,
            path: outputPath,
          } as CommandResults["latex.exportPdf"];
        }
        // 项目 ID 以外的信息（文件夹、信任状态）全部由后台进程自己查，渲染端不能指定。
        return await worker.request({
          type: command,
          ...(typeof payload.projectId === "string"
            ? { projectId: payload.projectId }
            : {}),
          ...(command === "latex.setTrust"
            ? { trusted: payload.trusted === true }
            : {}),
          ...(command === "latex.abort" && payload.draftOnly === true
            ? { draftOnly: true }
            : {}),
          ...(command === "latex.compile"
            ? {
                mainFile: String(payload.mainFile ?? ""),
                ...(payload.onlyCached === true ? { onlyCached: true } : {}),
                ...(Array.isArray(payload.drafts)
                  ? {
                      drafts: payload.drafts,
                      chapter:
                        typeof payload.chapter === "string"
                          ? payload.chapter
                          : undefined,
                    }
                  : {}),
                // 假引擎只在测试模式下生效，正式运行永远不会传给后台。
                ...(process.env.WORDHUB_MOCK === "1" &&
                process.env.WORDHUB_TECTONIC_PATH
                  ? { tectonicOverride: process.env.WORDHUB_TECTONIC_PATH }
                  : {}),
              }
            : {}),
          ...(command === "latex.readFile"
            ? { path: String(payload.path ?? "") }
            : {}),
          ...(["latex.syncSourceToPdf", "latex.syncPdfToSource"].includes(
            command,
          )
            ? {
                mainFile: String(payload.mainFile ?? ""),
                ...(command === "latex.syncSourceToPdf"
                  ? {
                      relativePath: String(payload.relativePath ?? ""),
                      line: Number(payload.line),
                      ...(payload.column === undefined
                        ? {}
                        : { column: Number(payload.column) }),
                    }
                  : {
                      page: Number(payload.page),
                      x: Number(payload.x),
                      y: Number(payload.y),
                    }),
              }
            : {}),
          ...(command === "latex.writeFile"
            ? {
                path: payload.path,
                content: payload.content,
                expectedHash: payload.expectedHash,
              }
            : {}),
          ...(command === "latex.setMainFile"
            ? { mainFile: String(payload.mainFile ?? "") }
            : {}),
        });
      }
      if (command === "academic.getConfig") {
        const payload =
          request.payload as CommandPayloads["academic.getConfig"];
        if (!projectId || payload.projectId !== projectId)
          throw new Error(m("只能读取当前活动项目的学术配置"));
        return await worker.request<CommandResults["academic.getConfig"]>({
          type: "academic.getConfig",
          projectId: payload.projectId,
        });
      }
      if (command === "academic.setConfig") {
        const payload =
          request.payload as CommandPayloads["academic.setConfig"];
        if (!projectId || payload.projectId !== projectId)
          throw new Error(m("只能修改当前活动项目的学术配置"));
        if (
          payload.patch.mounts !== undefined ||
          payload.patch.templatePath !== undefined
        )
          throw new Error(m("外部目录和模板必须通过系统选择对话框配置"));
        return await worker.request<CommandResults["academic.setConfig"]>({
          type: "academic.setConfig",
          projectId: payload.projectId,
          patch: {
            ...(payload.patch.scenario !== undefined
              ? { scenario: payload.patch.scenario }
              : {}),
            ...(payload.patch.manuscriptDir !== undefined
              ? { manuscriptDir: payload.patch.manuscriptDir }
              : {}),
          },
        });
      }
      if (command === "academic.chooseMount") {
        const payload =
          request.payload as CommandPayloads["academic.chooseMount"];
        if (!projectId || payload.projectId !== projectId)
          throw new Error(m("只能为当前活动项目挂载外部目录"));
        if (projectKind !== "academic")
          throw new Error(m("只有学术项目支持挂载只读外部目录"));
        // 目录路径只来自系统对话框，渲染端不能自行传入宿主机路径
        const choice = await dialog.showOpenDialog({
          title: t("挂载只读外部目录"),
          properties: ["openDirectory"],
        });
        const folder = choice.filePaths[0];
        if (choice.canceled || !folder)
          return { canceled: true } as CommandResults["academic.chooseMount"];
        const added = await worker.request<{
          config: CommandResults["academic.getConfig"];
          mount: NonNullable<CommandResults["academic.chooseMount"]["mount"]>;
        }>({
          type: "academic.addMount",
          projectId: payload.projectId,
          folderPath: folder,
          ...(payload.label ? { label: payload.label } : {}),
        });
        return {
          canceled: false,
          config: added.config,
          mount: added.mount,
        } as CommandResults["academic.chooseMount"];
      }
      if (command === "academic.removeMount") {
        const payload =
          request.payload as CommandPayloads["academic.removeMount"];
        if (!projectId || payload.projectId !== projectId)
          throw new Error(m("只能移除当前活动项目的挂载目录"));
        return await worker.request<CommandResults["academic.removeMount"]>({
          type: "academic.removeMount",
          projectId: payload.projectId,
          mountId: payload.mountId,
        });
      }
      if (command === "academic.workspaceTree") {
        const payload =
          request.payload as CommandPayloads["academic.workspaceTree"];
        if (!projectId || payload.projectId !== projectId)
          throw new Error(m("只能查看当前活动项目的工作区文件"));
        return await worker.request<CommandResults["academic.workspaceTree"]>({
          type: "academic.workspaceTree",
          projectId: payload.projectId,
          root: payload.root,
          path: payload.path,
          maxDepth: payload.maxDepth,
          maxEntries: payload.maxEntries,
          includeIgnored: payload.includeIgnored,
        });
      }
      if (command === "academic.workspaceSearch") {
        const payload =
          request.payload as CommandPayloads["academic.workspaceSearch"];
        if (!projectId || payload.projectId !== projectId)
          throw new Error(m("只能检索当前活动项目的工作区内容"));
        return await worker.request<CommandResults["academic.workspaceSearch"]>(
          {
            type: "academic.workspaceSearch",
            projectId: payload.projectId,
            query: payload.query,
            root: payload.root,
            path: payload.path,
            glob: payload.glob,
            caseSensitive: payload.caseSensitive,
            maxResults: payload.maxResults,
            includeIgnored: payload.includeIgnored,
          },
        );
      }
      if (command === "academic.workspaceRead") {
        const payload =
          request.payload as CommandPayloads["academic.workspaceRead"];
        if (!projectId || payload.projectId !== projectId)
          throw new Error(m("只能读取当前活动项目的工作区文件"));
        return await worker.request<CommandResults["academic.workspaceRead"]>({
          type: "academic.workspaceRead",
          projectId: payload.projectId,
          path: payload.path,
          root: payload.root,
          startLine: payload.startLine,
          endLine: payload.endLine,
        });
      }
      if (command === "academic.chooseTemplate") {
        const payload =
          request.payload as CommandPayloads["academic.chooseTemplate"];
        if (!projectId || payload.projectId !== projectId)
          throw new Error(m("只能为当前活动项目绑定 Word 模板"));
        if (projectKind !== "academic")
          throw new Error(m("只有学术项目支持 Word 模板导出"));
        const choice = await dialog.showOpenDialog({
          title: t("选择 Word 模板（.docx）"),
          properties: ["openFile"],
          filters: [{ name: t("Word 文档（.docx）"), extensions: ["docx"] }],
        });
        const templatePath = choice.filePaths[0];
        if (choice.canceled || !templatePath)
          return {
            canceled: true,
          } as CommandResults["academic.chooseTemplate"];
        const setResult = await worker.request<{
          config: CommandResults["academic.getConfig"];
          inspection: NonNullable<
            CommandResults["academic.chooseTemplate"]["inspection"]
          >;
        }>({
          type: "academic.setTemplate",
          projectId: payload.projectId,
          templatePath,
        });
        return {
          canceled: false,
          config: setResult.config,
          inspection: setResult.inspection,
        } as CommandResults["academic.chooseTemplate"];
      }
      if (command === "academic.clearTemplate") {
        const payload =
          request.payload as CommandPayloads["academic.clearTemplate"];
        if (!projectId || payload.projectId !== projectId)
          throw new Error(m("只能清除当前活动项目的 Word 模板"));
        if (projectKind !== "academic")
          throw new Error(m("只有学术项目支持 Word 模板管理"));
        return await worker.request<CommandResults["academic.clearTemplate"]>({
          type: "academic.clearTemplate",
          projectId: payload.projectId,
        });
      }
      if (command === "academic.inspectTemplate") {
        const payload =
          request.payload as CommandPayloads["academic.inspectTemplate"];
        if (!projectId || payload.projectId !== projectId)
          throw new Error(m("只能检查当前活动项目的 Word 模板"));
        if (projectKind !== "academic")
          throw new Error(m("只有学术项目支持 Word 模板解析"));
        return await worker.request<CommandResults["academic.inspectTemplate"]>(
          {
            type: "academic.inspectTemplate",
            projectId: payload.projectId,
          },
        );
      }
      if (command === "academic.exportTemplateDocx") {
        const payload =
          request.payload as CommandPayloads["academic.exportTemplateDocx"];
        if (!projectId || payload.projectId !== projectId || !linkedFolder)
          throw new Error(m("只能在当前活动项目中按模板导出 Word"));
        if (projectKind !== "academic")
          throw new Error(m("只有学术项目支持按 Word 模板导出"));
        const baseName =
          payload.scope === "chapter" && payload.chapterPath
            ? chapterPathLabel(path.basename(payload.chapterPath))
            : projectName;
        const choice = await dialog.showSaveDialog({
          title: t("保存按模板导出的 Word 文档"),
          defaultPath: path.join(
            linkedFolder,
            t("{baseName}-成品.docx", { baseName }),
          ),
          filters: [{ name: t("Word 文档"), extensions: ["docx"] }],
        });
        if (choice.canceled || !choice.filePath)
          return {
            canceled: true,
          } as CommandResults["academic.exportTemplateDocx"];
        return await worker.request<
          CommandResults["academic.exportTemplateDocx"]
        >({
          type: "academic.exportTemplateDocx",
          projectId: payload.projectId,
          scope: payload.scope,
          chapterPath: payload.chapterPath,
          outPath: choice.filePath,
        });
      }
      if (command === "app.setTheme") {
        const payload = request.payload as CommandPayloads["app.setTheme"];
        applyTheme(payload.preference, payload.resolved);
        return { applied: true } as CommandResults["app.setTheme"];
      }
      if (command === "app.setLocale") {
        const payload = request.payload as CommandPayloads["app.setLocale"];
        setLocale(payload.locale);
        return { applied: true } as CommandResults["app.setLocale"];
      }
      if (command === "app.updateState")
        return updater.getState() as CommandResults["app.updateState"];
      if (command === "app.checkForUpdates")
        return (await updater.checkForUpdates()) as CommandResults["app.checkForUpdates"];
      if (command === "app.downloadUpdate")
        return (await updater.downloadUpdate()) as CommandResults["app.downloadUpdate"];
      if (command === "app.cancelUpdateDownload")
        return updater.cancelDownload() as CommandResults["app.cancelUpdateDownload"];
      if (command === "app.installUpdate")
        return updater.installUpdate() as CommandResults["app.installUpdate"];
      if (command === "app.setUpdatePrefs") {
        const payload =
          request.payload as CommandPayloads["app.setUpdatePrefs"];
        return (await updater.setPrefs(
          payload,
        )) as CommandResults["app.setUpdatePrefs"];
      }
      if (command === "app.openReleasePage") {
        const payload =
          request.payload as CommandPayloads["app.openReleasePage"];
        return (await updater.openReleasePage(
          payload?.version,
        )) as CommandResults["app.openReleasePage"];
      }
      worker.restart();
      return { worker: worker.status } as CommandResults["run.restartWorker"];
    },
  );
}

async function runUtilitySpike(): Promise<void> {
  const artifactPath = path.join(root, "artifacts", "pi-utility-result.json");
  await fs.mkdir(path.dirname(artifactPath), { recursive: true });
  const events: Record<string, unknown>[] = [];
  const host = new PiWorkerHost((event) =>
    events.push(event.payload as Record<string, unknown>),
  );
  const chinesePath = path.join(root, "artifacts", "文枢-M0-中文路径");
  await fs.mkdir(chinesePath, { recursive: true });
  host.start();
  await waitFor(() => host.status === "ready", 5000);
  const abortRunId = "utility-abort";
  host.run({
    runId: abortRunId,
    prompt: "mock",
    mode: "mock",
    projectPath: chinesePath,
  });
  await delay(30);
  host.abort(abortRunId);
  await waitFor(() => events.some((item) => item.type === "run.aborted"), 2000);
  host.crash();
  await waitFor(() => host.status === "crashed", 5000);
  const crashed = true;
  host.restart();
  await waitFor(() => host.status === "ready", 5000);
  const live = Boolean(process.env.DEEPSEEK_API_KEY);
  const liveRuns: Record<string, unknown>[] = [];
  if (live) {
    for (const [model, reasoning] of [
      ["deepseek-v4-pro", "high"],
      ["deepseek-flash", "high"],
    ] as const) {
      const runId = `tool-${model}`;
      host.run({
        runId,
        prompt:
          "请严格完成两次工具调用后再回答：先调用工具传入‘第一次’，再调用工具传入‘第二次’。",
        model,
        reasoning,
        toolRoundTrip: true,
        projectPath: chinesePath,
      });
      await waitFor(
        () =>
          events.some(
            (item) => item.type === "run.finished" && item.runId === runId,
          ),
        180000,
      );
      liveRuns.push({
        model,
        reasoning,
        events: events.filter((item) => item.runId === runId),
      });
    }
  }
  host.stop();
  const liveRunsPassed = liveRuns.every((run) => {
    const runEvents = run.events as Array<{ type?: string }>;
    return (
      runEvents.some((event) => event.type === "run.finished") &&
      runEvents.filter((event) => event.type === "run.tool_execution_end")
        .length >= 2
    );
  });
  const result = {
    spike: "pi-electron-utility-process",
    ok:
      events.some((item) => item.type === "run.aborted") &&
      crashed &&
      (!live || liveRunsPassed),
    electronUtilityProcess: true,
    chinesePath,
    abort: events.some((item) => item.type === "run.aborted"),
    crashRestart:
      crashed &&
      events.some((item) => (item as { state?: string }).state === "crashed") &&
      events.some((item) => (item as { state?: string }).state === "ready"),
    live: live ? "passed" : "not-run",
    liveRuns,
    events,
  };
  await fs.writeFile(artifactPath, JSON.stringify(result, null, 2), "utf8");
  if (!result.ok && live) process.exitCode = 1;
  app.quit();
}

/** 测试在后台运行时把窗口放到屏幕外，不抢焦点。完全隐藏的窗口不绘制，截图会超时。 */
const HIDDEN_WINDOW = process.env.WORDHUB_HIDDEN_WINDOW === "1";
if (HIDDEN_WINDOW)
  app.commandLine.appendSwitch(
    "disable-features",
    "CalculateNativeWinOcclusion",
  );

async function createWindow(): Promise<void> {
  // 必须在加载页面之前设置：页面启动时的请求会拉起后台进程，晚了会落到默认存储目录。
  worker.setStorageRoot(app.getPath("userData"));
  const initial = OVERLAY[nativeTheme.shouldUseDarkColors ? "dark" : "light"];
  mainWindow = new BrowserWindow({
    width: 1440,
    height: 940,
    minWidth: 1080,
    minHeight: 720,
    show: false,
    ...(HIDDEN_WINDOW ? { x: -10_000, y: 0, skipTaskbar: true } : {}),
    backgroundColor: initial.background,
    title: t("文枢 · WordHub"),
    titleBarStyle: "hidden",
    titleBarOverlay:
      process.platform === "darwin"
        ? undefined
        : {
            color: initial.color,
            symbolColor: initial.symbolColor,
            height: TITLEBAR_HEIGHT,
          },
    webPreferences: {
      preload: path.join(
        path.dirname(fileURLToPath(import.meta.url)),
        "../preload/index.cjs",
      ),
      contextIsolation: true,
      sandbox: true,
      // 看不见的窗口默认会放慢定时器和动画
      backgroundThrottling: !HIDDEN_WINDOW,
    },
  });
  // 渲染进程只加载应用自身页面；外链一律拒绝，避免被注入内容带走窗口。
  mainWindow.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
  mainWindow.webContents.on("will-navigate", (event, url) => {
    if (!url.startsWith(process.env.ELECTRON_RENDERER_URL ?? "file://"))
      event.preventDefault();
  });
  mainWindow.once("ready-to-show", () =>
    HIDDEN_WINDOW ? mainWindow?.showInactive() : mainWindow?.show(),
  );
  mainWindow.on("closed", () => {
    mainWindow = null;
  });
  const query = process.env.WORDHUB_DEMO === "1" ? { demo: "1" } : undefined;
  const rendererUrl = process.env.ELECTRON_RENDERER_URL;
  if (rendererUrl)
    await mainWindow.loadURL(query ? `${rendererUrl}?demo=1` : rendererUrl);
  else
    await mainWindow.loadFile(
      path.join(
        path.dirname(fileURLToPath(import.meta.url)),
        "../renderer/index.html",
      ),
      { query },
    );
  worker.start();
  void updater.init();
  void restoreRecentProject();
}

async function restoreRecentProject(): Promise<void> {
  try {
    await waitFor(() => worker.status === "ready", 5000);
    const recent = await worker.request<CommandResults["project.listRecent"]>({
      type: "project.listRecent",
    });
    const project = recent.projects.sort((a, b) =>
      b.updatedAt.localeCompare(a.updatedAt),
    )[0];
    if (!project || projectId) return;
    const sessions = await worker.request<CommandResults["session.list"]>({
      type: "session.list",
      projectId: project.id,
    });
    if (projectId) return;
    activateProject({ ...project, sessionId: sessions.sessions[0]?.id });
    sendToRenderer({
      type: "workspace.snapshot",
      payload: snapshot(),
    });
  } catch (error) {
    console.error("[wordhub-main] restore recent project failed", error);
  }
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
async function waitFor(
  predicate: () => boolean,
  timeoutMs: number,
): Promise<void> {
  const start = Date.now();
  while (!predicate()) {
    if (Date.now() - start > timeoutMs)
      throw new Error("timed out waiting for utility process");
    await delay(25);
  }
}

app
  .whenReady()
  .then(async () => {
    if (process.argv.includes("--wordhub-pi-spike")) return runUtilitySpike();
    // 界面加载后会告诉主进程实际的语言，此前按系统语言
    setLocale(resolveLocale("system", app.getLocale()));
    registerIpc();
    await createWindow();
  })
  .catch(async (error: unknown) => {
    console.error("[wordhub-main] startup failed", error);
    if (process.argv.includes("--wordhub-pi-spike")) {
      await fs.mkdir(path.join(root, "artifacts"), { recursive: true });
      await fs.writeFile(
        path.join(root, "artifacts", "pi-utility-result.json"),
        JSON.stringify(
          {
            spike: "pi-electron-utility-process",
            ok: false,
            error: error instanceof Error ? error.message : String(error),
          },
          null,
          2,
        ),
      );
    }
    app.exit(1);
  });

app.on("before-quit", () => {
  updater.dispose();
  worker.stop();
});

app.on("window-all-closed", () => {
  if (process.platform !== "darwin") app.quit();
});
