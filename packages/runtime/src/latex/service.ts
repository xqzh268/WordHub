import { spawn } from "node:child_process";
import {
  realpath,
  copyFile,
  lstat,
  mkdir,
  mkdtemp,
  readFile,
  writeFile,
  rm,
  stat,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import type {
  CommandPayloads,
  LatexCompileResultPayload,
  LatexEngineStatusPayload,
  LatexInstallProgress,
  LatexTrustPayload,
} from "@wordhub/contracts";
import { safeProjectTarget, type WordHubStore } from "@wordhub/store";
import {
  attributeToIncluded,
  dropCopyOnlyErrors,
  type LatexCheckResult,
  mergeLatexIssues,
  toLatexIssues,
} from "./check.js";
import { compileLatex, type LatexCompileResult } from "./compiler.js";
import { parseLatexDiagnostics } from "./diagnostics.js";
import {
  clearEngineCache,
  getEngineStatus,
  installEngine,
  type EngineStatus,
} from "./engine.js";
import {
  listLatexFiles,
  isLatexSourceFile,
  normalizeLatexPath,
  readLatexFile,
  readLatexMainFile,
  setLatexMainFile,
  writeLatexFile,
} from "./files.js";
import {
  createLatexPdfPreviewStore,
  latexInputFingerprint,
} from "./pdf-preview.js";
import { findOutsidePaths } from "./sanitize.js";
import {
  mapPdfToSource,
  mapSourceToPdf,
  resolveSyncTeXPath,
} from "./synctex.js";
import { LatexTrustStore, isFreshFolder } from "./trust.js";

/** 返回给界面的日志尾部上限（字符）。 */
export const LATEX_UI_LOG_LIMIT = 20_000;
/** 冷启动会下载宏包 bundle，实测首次编译约 4 分钟，超时放宽到 10 分钟。 */
export const LATEX_COMPILE_TIMEOUT_MS = 600_000;
/** 检查需要全部诊断：默认上限会被大量无关警告占满，漏掉超宽。 */
const CHECK_DIAGNOSTIC_LIMIT = 5000;
/** 联网取宏包失败，与正文无关。 */
const DOWNLOAD_FAILURE =
  /error sending request|dns error|failed to (?:download|fetch|connect)|could ?n[o']t (?:connect|resolve)/iu;

export interface LatexServiceDeps {
  storageRoot: string;
  /** 取项目登记的链接文件夹；项目不存在时抛错。 */
  projectFolder: (projectId: string) => string;
  projectStore: (projectId: string) => Promise<WordHubStore>;
  post: (message: Record<string, unknown>) => void;
  /** 以下仅供测试注入。 */
  compile?: typeof compileLatex;
  install?: typeof installEngine;
  engineStatus?: typeof getEngineStatus;
  clearCache?: typeof clearEngineCache;
}

export function chapterPreviewSource(source: string, file: string) {
  if (!/^chapters\/[\p{L}\d_-]+\.tex$/u.test(file)) return;
  const lines = source.split("\n");
  const commands = lines.map((l) => l.split("%")[0]!.trim());
  if (
    !commands.some((l) =>
      /^\\documentclass(?:\[[^\]]*\])?\{ustcthesis\}$/u.test(l),
    )
  )
    return;
  const start = commands.indexOf("\\begin{document}");
  const body = commands.indexOf("\\mainmatter");
  const target = commands.indexOf("\\include{" + file.slice(0, -4) + "}");
  if (start < 0 || body <= start || target <= body) return;
  const before = commands.slice(body + 1, target).filter(Boolean);
  if (before.some((l) => !/^\\include\{chapters\/[\p{L}\d_-]+\}$/u.test(l)))
    return;
  return [
    ...lines.slice(0, start + 1),
    ...Array(body - start - 1).fill(""),
    "\\mainmatter\\setcounter{chapter}{" + before.length + "}",
    ...Array(target - body - 1).fill(""),
    lines[target],
    "\\end{document}",
  ].join("\n");
}
export interface LatexCompileRequest {
  chapter?: string;
  drafts?: CommandPayloads["latex.compile"]["drafts"];
  projectId: string;
  mainFile: string;
  /** 只使用 Tectonic 已有缓存，不联网下载宏包。 */
  onlyCached?: boolean;
  /** 主进程在测试模式下传入的假引擎路径；正式运行永远不会设置。 */
  tectonicOverride?: string;
}

/** 后台检查专用的编译方式，界面发起的编译不使用。 */
interface LatexCheckOptions {
  signal?: AbortSignal;
  /** 在临时副本里遇错继续，收集全部错误；不影响构建结果和预览。 */
  collectErrors: boolean;
}

/** 等待编译结束；取消时提前返回。 */
const untilDone = (done: Promise<void>, signal?: AbortSignal) =>
  new Promise<void>((resolve) => {
    if (signal?.aborted) return resolve();
    const settle = () => {
      signal?.removeEventListener("abort", settle);
      resolve();
    };
    signal?.addEventListener("abort", settle, { once: true });
    void done.then(settle);
  });

const tail = (text: string, limit: number): string =>
  text.length > limit ? text.slice(text.length - limit) : text;

export function createLatexService(deps: LatexServiceDeps) {
  const engineRoot = path.join(deps.storageRoot, "engines");
  const trust = new LatexTrustStore(deps.storageRoot);
  const pdfPreviews = createLatexPdfPreviewStore(deps.storageRoot);
  const compile = deps.compile ?? compileLatex;
  const install = deps.install ?? installEngine;
  const statusOf = deps.engineStatus ?? getEngineStatus;
  const clearCache = deps.clearCache ?? clearEngineCache;
  let installing: AbortController | undefined;
  /**
   * 每个项目同一时间只允许一个编译：新请求会中止进行中的旧请求（旧请求返回 aborted），
   * 等旧进程完全退出后再开始，避免两个进程同时写同一个输出目录。
   */
  const inflight = new Map<
    string,
    { controller: AbortController; done: Promise<void>; draft: boolean }
  >();
  const mainFileWrites = new Map<string, Promise<unknown>>();

  const toPayload = (status: EngineStatus): LatexEngineStatusPayload => ({
    state: status.state,
    version: status.version,
    cacheDir: status.cacheDir,
    cacheBytes: status.cacheBytes,
    installing: installing !== undefined,
  });

  const emptyResult = (
    status: LatexCompileResultPayload["status"],
    message: string,
    extra: Partial<LatexCompileResultPayload> = {},
  ): LatexCompileResultPayload => ({
    status,
    message,
    exitCode: null,
    durationMs: 0,
    truncated: false,
    log: "",
    diagnostics: [],
    readOutsideProject: false,
    outsidePaths: [],
    ...extra,
  });

  const toCompilePayload = async (
    result: LatexCompileResult,
    projectRoot: string,
    diagnosticLimit?: number,
  ): Promise<LatexCompileResultPayload> => {
    const streams = [result.stdout, result.stderr].filter(Boolean);
    const combined = streams.join("\n");
    const outsidePaths = findOutsidePaths(combined, projectRoot);
    return {
      status: result.status,
      ...(result.missingTool ? { missingTool: result.missingTool } : {}),
      exitCode: result.exitCode,
      durationMs: result.durationMs,
      truncated: result.truncated,
      log: tail(combined, LATEX_UI_LOG_LIMIT),
      diagnostics: await parseLatexDiagnostics(
        streams,
        projectRoot,
        diagnosticLimit,
      ),
      readOutsideProject: outsidePaths.length > 0,
      outsidePaths,
    };
  };

  const service = {
    engineRoot,
    trust,
    async engineStatus(): Promise<LatexEngineStatusPayload> {
      return toPayload(await statusOf(engineRoot));
    },
    async installEngine(): Promise<{
      canceled: boolean;
      status: LatexEngineStatusPayload;
    }> {
      if (installing) throw new Error("LaTeX 引擎正在安装，请等待完成或先取消");
      const controller = new AbortController();
      installing = controller;
      let lastPost = 0;
      try {
        const status = await install({
          engineRoot,
          signal: controller.signal,
          onProgress: (progress) => {
            // 下载分块很碎，限制到约每 100ms 一条；最后一块总是发送。
            const now = Date.now();
            const last = progress.receivedBytes >= progress.totalBytes;
            if (!last && now - lastPost < 100) return;
            lastPost = now;
            deps.post({
              type: "latex.installProgress",
              receivedBytes: progress.receivedBytes,
              totalBytes: progress.totalBytes,
            } satisfies LatexInstallProgress);
          },
        });
        installing = undefined;
        return { canceled: false, status: toPayload(status) };
      } catch (error) {
        const canceled =
          controller.signal.aborted ||
          (error instanceof Error && error.name === "AbortError");
        installing = undefined;
        if (!canceled) throw error;
        return {
          canceled: true,
          status: toPayload(await statusOf(engineRoot)),
        };
      }
    },
    cancelInstall(): { canceled: boolean } {
      if (!installing) return { canceled: false };
      installing.abort();
      return { canceled: true };
    },
    async clearCache(): Promise<LatexEngineStatusPayload> {
      if (inflight.size > 0)
        throw new Error("有编译正在进行，请稍后再清理缓存");
      await clearCache(engineRoot);
      return toPayload(await statusOf(engineRoot));
    },
    async files(projectId: string) {
      return listLatexFiles(deps.projectFolder(projectId));
    },
    async readPdf(projectId: string) {
      return pdfPreviews.read(projectId, deps.projectFolder(projectId));
    },
    /** 将项目内源码行定位到最近的 PDF 锚点。 */
    async syncSourceToPdf(request: CommandPayloads["latex.syncSourceToPdf"]) {
      const folder = deps.projectFolder(request.projectId);
      const synctexPath = await resolveSyncTeXPath(folder, request.mainFile);
      const relativePath = normalizeLatexPath(request.relativePath);
      if (!isLatexSourceFile(relativePath))
        throw new Error("SyncTeX 源码路径无效");
      if (!Number.isInteger(request.line) || request.line <= 0)
        throw new Error("SyncTeX 源码行号无效");
      return mapSourceToPdf(folder, synctexPath, {
        relativePath,
        line: request.line,
        column: request.column,
      });
    },
    /** 将 PDF 页面的坐标定位到项目内源码行。 */
    async syncPdfToSource(request: CommandPayloads["latex.syncPdfToSource"]) {
      const folder = deps.projectFolder(request.projectId);
      const synctexPath = await resolveSyncTeXPath(folder, request.mainFile);
      if (!Number.isInteger(request.page) || request.page <= 0)
        throw new Error("SyncTeX PDF 页码无效");
      if (!Number.isFinite(request.x) || !Number.isFinite(request.y))
        throw new Error("SyncTeX PDF 坐标无效");
      return mapPdfToSource(folder, synctexPath, {
        page: request.page,
        x: request.x,
        y: request.y,
      });
    },
    async readFile(projectId: string, relativePath: string) {
      return readLatexFile(deps.projectFolder(projectId), relativePath);
    },
    async writeFile(request: CommandPayloads["latex.writeFile"]) {
      const folder = deps.projectFolder(request.projectId);
      const result = await writeLatexFile(
        folder,
        await deps.projectStore(request.projectId),
        request,
      );
      if (result.status === "saved")
        await pdfPreviews.markDirty(request.projectId, folder);
      return result;
    },
    async sourceChanged(projectId: string): Promise<void> {
      await pdfPreviews.markDirty(projectId, deps.projectFolder(projectId));
    },
    async setMainFile(projectId: string, mainFile: string) {
      const folder = deps.projectFolder(projectId);
      const resolved = path.resolve(folder);
      const key =
        process.platform === "win32" ? resolved.toLowerCase() : resolved;
      const previous = mainFileWrites.get(key) ?? Promise.resolve();
      const saving = previous
        .catch(() => undefined)
        .then(() => setLatexMainFile(folder, mainFile));
      mainFileWrites.set(key, saving);
      try {
        return await saving;
      } finally {
        if (mainFileWrites.get(key) === saving) mainFileWrites.delete(key);
      }
    },
    async trustStatus(projectId: string): Promise<LatexTrustPayload> {
      return trust.status(projectId, deps.projectFolder(projectId));
    },
    async setTrust(
      projectId: string,
      trusted: boolean,
    ): Promise<LatexTrustPayload> {
      // 撤销信任时，进行中的编译立即中止。
      if (!trusted) inflight.get(projectId)?.controller.abort();
      return trust.set(
        projectId,
        deps.projectFolder(projectId),
        trusted,
        "user",
      );
    },
    /** 项目刚被链接：只有在 WordHub 内新建的学术项目（空文件夹）才默认信任。 */
    async noteProjectLinked(
      project: { id: string; kind: string; folderPath: string },
      fresh: boolean,
    ): Promise<void> {
      if (fresh && project.kind === "academic")
        await trust.set(project.id, project.folderPath, true, "created");
    },
    isFreshFolder,
    async compile(
      request: LatexCompileRequest,
      check?: LatexCheckOptions,
    ): Promise<LatexCompileResultPayload> {
      const folder = deps.projectFolder(request.projectId);
      const state = await trust.status(request.projectId, folder);
      if (!state.trusted) {
        await pdfPreviews.markStale(request.projectId, folder, "untrusted");
        return emptyResult(
          "untrusted",
          "此项目尚未被信任。LaTeX 编译可读写项目外的文件，请确认来源可靠后再信任。",
        );
      }
      let tectonicPath = request.tectonicOverride;
      if (!tectonicPath) {
        const engine = await statusOf(engineRoot);
        if (engine.state !== "ready" || !engine.executablePath) {
          await pdfPreviews.markStale(
            request.projectId,
            folder,
            "missing-tool",
          );
          return emptyResult(
            "missing-tool",
            engine.state === "corrupt"
              ? "LaTeX 引擎已损坏，请在设置中重新安装。"
              : "尚未安装 LaTeX 引擎，请在设置中安装。",
            { missingTool: "tectonic" },
          );
        }
        tectonicPath = engine.executablePath;
      }
      const projectRoot = await realpath(folder);

      // 后台检查等进行中的编译结束，不打断它；等待期间信任可能被撤销
      for (
        let running = inflight.get(request.projectId);
        check && running;
        running = inflight.get(request.projectId)
      ) {
        await untilDone(running.done, check.signal);
        if (check.signal?.aborted) return emptyResult("aborted", "检查已取消");
        if (!(await trust.status(request.projectId, folder)).trusted)
          return emptyResult("untrusted", "此项目尚未被信任。");
      }
      const previous = inflight.get(request.projectId);
      previous?.controller.abort();
      const controller = new AbortController();
      const cancel = () => controller.abort();
      check?.signal?.addEventListener("abort", cancel, { once: true });
      if (check?.signal?.aborted) cancel();
      let release: () => void = () => undefined;
      const entry = {
        draft: !!request.drafts,
        controller,
        done: new Promise<void>((resolve) => {
          release = resolve;
        }),
      };
      inflight.set(request.projectId, entry);
      const isolated = !!request.drafts || !!check?.collectErrors;
      let temp: string | undefined;
      try {
        await previous?.done;
        if (controller.signal.aborted)
          return emptyResult("aborted", "已被新的编译请求取代");
        // 测试用假引擎是 JS 脚本：借当前可执行文件以 Node 模式运行。
        const script = /\.(?:mjs|cjs|js)$/iu.test(tectonicPath);
        const spawnProcess = script
          ? (((command: string, args: readonly string[], options: object) =>
              spawn(process.execPath, [command, ...args], {
                ...options,
                env: {
                  ...(options as { env?: NodeJS.ProcessEnv }).env,
                  ELECTRON_RUN_AS_NODE: "1",
                },
              })) as unknown as typeof spawn)
          : undefined;
        const progress = (stage: string) =>
          deps.post({
            type: "latex.compileProgress",
            projectId: request.projectId,
            stage,
          });
        const inputs = isolated
          ? undefined
          : await latexInputFingerprint(folder);
        if (isolated) {
          progress(request.drafts ? "准备草稿" : "准备检查");
          temp = await mkdtemp(path.join(tmpdir(), "wordhub-preview-"));
          const { files } = await listLatexFiles(projectRoot);
          const edits = new Map(
            (request.drafts ?? []).map((d) => [
              normalizeLatexPath(d.path),
              d.content,
            ]),
          );
          let bytes = 0;
          const copies: Array<() => Promise<void>> = [];
          const directories = new Set<string>();
          for (const file of files) {
            if (controller.signal.aborted)
              return emptyResult("aborted", "预览已停止");
            const target = path.join(temp, normalizeLatexPath(file.path));
            const text = edits.get(file.path);
            bytes += text === undefined ? file.size : Buffer.byteLength(text);
            if (bytes > 512 * 1024 * 1024)
              throw new Error("预览资源超过 512 MB，请使用完整编译");
            directories.add(path.dirname(target));
            if (text !== undefined && isLatexSourceFile(file.path)) {
              copies.push(() => writeFile(target, text));
              edits.delete(file.path);
            } else
              copies.push(() =>
                copyFile(path.join(projectRoot, file.path), target),
              );
          }
          if (edits.size)
            throw new Error("草稿文件不在当前项目，请刷新文件列表");
          for (const dir of directories) await mkdir(dir, { recursive: true });
          // Wait for all writes in the current batch before cleaning up the temporary directory.
          for (let i = 0; i < copies.length; i += 8) {
            if (controller.signal.aborted)
              return emptyResult("aborted", "预览已停止");
            const batch = await Promise.allSettled(
              copies.slice(i, i + 8).map((copy) => copy()),
            );
            for (const result of batch)
              if (result.status === "rejected") throw result.reason;
          }
          const stem = path.basename(
            request.mainFile,
            path.extname(request.mainFile),
          );
          for (const ext of [".aux", ".bbl", ".toc", ".lof", ".lot", ".out"]) {
            const name = stem + ext;
            await copyFile(
              path.join(projectRoot, ".wordhub", "build", "latex", name),
              path.join(temp, name),
            ).catch(() => undefined);
          }
          for (const file of files.filter(
            (f) => f.path.endsWith(".tex") && f.path.includes("/"),
          )) {
            const aux = file.path.slice(0, -4) + ".aux";
            await copyFile(
              path.join(projectRoot, ".wordhub", "build", "latex", aux),
              path.join(temp, aux),
            ).catch(() => undefined);
          }
        }
        let previewChapter: string | undefined;
        if (temp && request.chapter && request.mainFile === "main.tex") {
          const main = path.join(temp, "main.tex");
          const chapter = chapterPreviewSource(
            await readFile(main, "utf8"),
            request.chapter,
          );
          if (chapter) {
            await writeFile(main, chapter);
            previewChapter = request.chapter;
          }
        }
        progress("启动排版引擎");
        const result = await compile({
          projectRoot: temp ?? projectRoot,
          quick: !!temp,
          onProgress: progress,
          mainFile: request.mainFile,
          ...(request.onlyCached || request.drafts ? { onlyCached: true } : {}),
          ...(check?.collectErrors ? { continueOnErrors: true } : {}),
          tectonicPath,
          cacheRoot: path.join(engineRoot, "tectonic-cache"),
          timeoutMs: LATEX_COMPILE_TIMEOUT_MS,
          signal: controller.signal,
          ...(spawnProcess ? { spawnProcess } : {}),
        });
        const payload = await toCompilePayload(
          result,
          temp ?? projectRoot,
          check ? CHECK_DIAGNOSTIC_LIMIT : undefined,
        );
        if (temp) {
          if (
            request.drafts &&
            result.status === "succeeded" &&
            result.pdfPath &&
            !controller.signal.aborted
          ) {
            if ((await stat(result.pdfPath)).size > 32 * 1024 * 1024)
              throw new Error("预览 PDF 超过 32 MB");
            return {
              ...payload,
              previewChapter,
              previewData: new Uint8Array(await readFile(result.pdfPath)),
            };
          }
          return payload;
        }
        if (
          result.status === "succeeded" &&
          result.pdfPath &&
          (await pdfPreviews.recordSuccess(
            request.projectId,
            folder,
            request.mainFile,
            result.pdfPath,
            inputs,
          ))
        )
          return payload;
        await pdfPreviews.markStale(
          request.projectId,
          folder,
          result.status === "succeeded" ? "failed" : result.status,
        );
        return payload;
      } catch (error) {
        if (isolated) throw error;
        await pdfPreviews.markStale(
          request.projectId,
          folder,
          controller.signal.aborted ? "aborted" : "failed",
        );
        throw error;
      } finally {
        check?.signal?.removeEventListener("abort", cancel);
        if (temp)
          await rm(temp, { recursive: true, force: true, maxRetries: 2 }).catch(
            () => undefined,
          );
        release();
        if (inflight.get(request.projectId) === entry)
          inflight.delete(request.projectId);
      }
    },
    abort(projectId: string, draftOnly = false): { aborted: boolean } {
      const entry = inflight.get(projectId);
      if (!entry || (draftOnly && !entry.draft)) return { aborted: false };
      entry.controller.abort();
      return { aborted: true };
    },
    /** 后台检查主文件：不打断用户的编译，条件不具备时只说明原因。 */
    async check(
      projectId: string,
      options: { signal?: AbortSignal } = {},
    ): Promise<LatexCheckResult> {
      const { signal } = options;
      const skipped = (reason: string): LatexCheckResult => ({
        status: "skipped",
        reason,
        issues: [],
      });
      const folder = deps.projectFolder(projectId);
      if (!(await trust.status(projectId, folder)).trusted)
        return skipped("项目尚未被信任");
      // 假引擎只在模拟模式下生效，条件与主进程一致
      const tectonicOverride =
        (process.env.WORDHUB_MOCK === "1" &&
          process.env.WORDHUB_TECTONIC_PATH) ||
        undefined;
      if (!tectonicOverride) {
        const engine = await statusOf(engineRoot);
        if (engine.state !== "ready" || !engine.executablePath)
          return skipped(
            engine.state === "corrupt"
              ? "LaTeX 引擎已损坏，请在设置中重新安装"
              : "尚未安装 LaTeX 引擎",
          );
      }
      const mainFile = await readLatexMainFile(folder).catch(() => undefined);
      const hasMainFile =
        mainFile !== undefined &&
        (await safeProjectTarget(folder, mainFile)
          .then(lstat)
          .then(
            (info) => info.isFile(),
            () => false,
          ));
      if (!hasMainFile)
        return skipped(
          mainFile ? `没有找到主文件 ${mainFile}` : "没有找到主文件",
        );

      const request = { projectId, mainFile, tectonicOverride };
      const unfinished = (result: LatexCompileResultPayload) => {
        switch (result.status) {
          case "succeeded":
          case "failed":
            return undefined;
          case "aborted":
            return signal?.aborted ? "检查已取消" : "被你的操作中断";
          case "timeout":
            return "编译超时";
          case "offline-cache-miss":
            return "缺少宏包缓存，请先联网编译一次";
          case "missing-tool":
            return `缺少外部工具 ${result.missingTool ?? ""}`.trim();
          case "untrusted":
            return "项目尚未被信任";
        }
      };
      const root = await realpath(folder);
      const issuesOf = async (result: LatexCompileResultPayload) =>
        attributeToIncluded(toLatexIssues(result.diagnostics), root);
      try {
        const full = await service.compile(request, {
          signal,
          collectErrors: false,
        });
        const reason = unfinished(full);
        if (reason) return skipped(reason);
        const issues = await issuesOf(full);
        if (full.status === "succeeded") {
          const merged = mergeLatexIssues(issues);
          return { status: merged.length ? "issues" : "clean", issues: merged };
        }
        if (
          DOWNLOAD_FAILURE.test(full.log) &&
          !issues.some((issue) => issue.kind === "error" && issue.file)
        )
          return skipped("宏包下载失败，请检查网络后重试");

        // 引擎默认停在第一个错误。第二次编译没跑完时，仍用第一次的结果。
        const all = await service
          .compile(request, { signal, collectErrors: true })
          .catch(() => undefined);
        if (all?.status === "aborted") return skipped(unfinished(all)!);
        const collected = all
          ? await dropCopyOnlyErrors(await issuesOf(all), root)
          : [];
        const merged = mergeLatexIssues([...issues, ...collected]);
        // 没有任何错误说明时也不能当作通过
        if (!merged.some((issue) => issue.kind === "error"))
          merged.push({
            file: "",
            kind: "error",
            message: "编译失败，引擎没有给出错误说明",
          });
        return { status: "issues", issues: merged };
      } catch (error) {
        return skipped(
          `编译没有完成：${error instanceof Error ? error.message : String(error)}`,
        );
      }
    },
  };
  return service;
}

export type LatexService = ReturnType<typeof createLatexService>;
