import type { PreviewSession } from "../state/instant-preview";
import { useStore } from "zustand";
import { createPortal } from "react-dom";
import type {
  LatexCompileResultPayload,
  LatexDiagnosticLocationPayload,
  LatexTrustPayload,
} from "@wordhub/contracts";
import { ChevronDown, ShieldAlert } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { cleanIpcError } from "../lib/errors";
import { collectDrafts, useDraftText } from "../state/latex-source";
import { m, t, tm } from "../../i18n";

function describe(result: LatexCompileResultPayload): string {
  const seconds = (result.durationMs / 1000).toFixed(1);
  switch (result.status) {
    case "succeeded":
      return t("编译成功，用时 {n} 秒", { n: seconds });
    case "failed":
      return t("编译失败（退出码 {code}）", {
        code: result.exitCode ?? t("无"),
      });
    case "timeout":
      return t("编译超时，已停止");
    case "aborted":
      return t("编译已停止");
    case "offline-cache-miss":
      return t("离线且缓存中缺少所需宏包");
    case "missing-tool":
      return result.message
        ? tm(result.message)
        : result.missingTool
          ? t("缺少外部工具：{tool}", { tool: result.missingTool })
          : t("缺少外部工具");
    case "untrusted":
      return result.message ? tm(result.message) : t("项目未信任，已拒绝编译");
  }
}

export function LatexCompilePanel({
  session,
  tools,
  setStatus,
  projectId,
  mainFile,
  updatingFiles,
  sourcePaths,
  onJumpToSource,
  onCompileComplete,
  agentRevision,
  selectedPath,
}: {
  session: PreviewSession;
  tools: HTMLDivElement | null;
  setStatus: (el: HTMLDivElement | null) => void;
  projectId: string;
  mainFile?: string;
  updatingFiles: boolean;
  sourcePaths: ReadonlySet<string>;
  onJumpToSource: (location: LatexDiagnosticLocationPayload) => void;
  onCompileComplete: (draft?: Uint8Array, chapter?: string) => void;
  agentRevision: number;
  selectedPath?: string;
}) {
  const [drawer, setDrawer] = useState<string>();
  const toggle = (tab: string) =>
    setDrawer((value) => (value === tab ? undefined : tab));
  const [trust, setTrust] = useState<LatexTrustPayload | null>(null);
  const [compiling, setCompiling] = useState<string>();
  const [lastResult, setLastResult] = useState<{
    mainFile: string;
    result: LatexCompileResultPayload;
  }>();
  const [onlyCached, setOnlyCached] = useState(false);
  const [error, setError] = useState<string>();
  const trustRequest = useRef<symbol | null>(null);
  const result =
    lastResult?.mainFile === mainFile ? lastResult?.result : undefined;

  const updateTrust = useCallback(
    async (confirm: boolean) => {
      const id = Symbol();
      trustRequest.current = id;
      try {
        const next = confirm
          ? await window.wordhub.invoke("latex.setTrust", {
              projectId,
              trusted: true,
            })
          : await window.wordhub.invoke("latex.trustStatus", { projectId });
        if (trustRequest.current === id) setTrust(next);
      } catch (cause) {
        if (trustRequest.current === id) setError(cleanIpcError(cause));
      }
    },
    [projectId],
  );

  useEffect(() => {
    void updateTrust(false);
    return () => {
      trustRequest.current = null;
    };
  }, [updateTrust]);

  const confirmTrust = () => {
    setError(undefined);
    void updateTrust(true);
  };

  const live = useStore(session.store, (s) => s.live);
  const setLive = session.toggle;
  const [elapsed, setElapsed] = useState(0);
  const [stage, setStage] = useState("");
  const [quick, setQuick] = useState(false);
  const drafts = useDraftText(projectId, live);
  const [single, setSingle] = useState(true);
  const chapter =
    single &&
    selectedPath?.startsWith("chapters/") &&
    selectedPath.endsWith(".tex")
      ? selectedPath
      : undefined;
  const version = useRef(0);
  const pending = useRef(false);
  const last = useRef(new Map<boolean, number>());
  const active = useRef<"draft" | "full" | null>(null);
  useEffect(() => {
    if (!compiling) return;
    const start = Date.now();
    const clock = setInterval(
      () => setElapsed(Math.floor((Date.now() - start) / 1000)),
      1000,
    );
    const off = window.wordhub.subscribe((event) => {
      if (event.type !== "run.event") return;
      const msg = event.payload as {
        type: string;
        stage: string;
        projectId: string;
      };
      if (msg.type === "latex.compileProgress" && msg.projectId === projectId)
        setStage(msg.stage);
    });
    return () => {
      clearInterval(clock);
      off();
    };
  }, [compiling, projectId]);
  const compile = async (preview = false) => {
    if (!mainFile || updatingFiles || active.current || !trust?.trusted) return;
    const current = version.current;
    const edit = session.store.getState().edit;
    pending.current = false;
    active.current = preview ? "draft" : "full";
    setQuick(preview);
    setElapsed(0);
    setStage(preview ? m("准备草稿") : m("正在编译"));
    setError(undefined);
    setLastResult(undefined);
    setCompiling(mainFile);
    try {
      const next = await window.wordhub.invoke("latex.compile", {
        projectId,
        mainFile,
        ...(onlyCached ? { onlyCached: true } : {}),
        ...(preview ? { drafts: collectDrafts(projectId), chapter } : {}),
      });
      if (
        preview &&
        (current !== version.current || session.store.getState().edit !== edit)
      )
        return;
      if (next.status === "succeeded")
        last.current.set(preview, Math.round(next.durationMs / 1000));
      if (preview && next.previewData)
        onCompileComplete(next.previewData, next.previewChapter);
      if (preview && !next.previewData) session.clear(edit);
      setLastResult({ mainFile, result: next });
      if (next.status === "failed")
        setDrawer(next.diagnostics.length ? "issues" : "log");
      if (next.status === "untrusted" && trustRequest.current)
        void updateTrust(false);
    } catch (cause) {
      if (
        preview &&
        (current !== version.current || session.store.getState().edit !== edit)
      )
        return;
      if (preview) session.clear(edit);
      setError(cleanIpcError(cause));
    } finally {
      active.current = null;
      setCompiling(undefined);
      if (!preview) onCompileComplete();
      if (pending.current) void compileRef.current(true);
    }
  };

  const compileRef = useRef(compile);
  compileRef.current = compile;
  useEffect(() => {
    if (!live || !mainFile || !trust?.trusted || updatingFiles) return;
    const timer = setTimeout(() => {
      pending.current = true;
      if (active.current === "draft") {
        void window.wordhub
          .invoke("latex.abort", { projectId, draftOnly: true })
          .catch(() => {});
        return;
      }
      void compileRef.current(true);
    }, 230);
    return () => {
      clearTimeout(timer);
      version.current++;
      pending.current = false;
    };
  }, [
    live,
    chapter,
    mainFile,
    trust?.trusted,
    drafts,
    agentRevision,
    updatingFiles,
    projectId,
  ]);
  const stop = () => {
    setLive(false);
    void window.wordhub.invoke("latex.abort", { projectId }).catch(() => {
      /* 没有进行中的编译时无需处理 */
    });
  };
  const fonts =
    result?.outsidePaths.filter((p) =>
      /^[a-z]:[\\/]windows[\\/]fonts[\\/][^\\/:]+?\.(?:ttf|ttc|otf)(?:[\x60'"]?; build may not be reproducible in other environments)?$/iu.test(
        p,
      ),
    ) ?? [];
  const outside = result?.outsidePaths.filter((p) => !fonts.includes(p)) ?? [];

  return (
    <div className="latex-panel" data-testid="latex-panel">
      {trust && !trust.trusted && (
        <div
          className="latex-trust-banner"
          role="alert"
          data-testid="latex-trust-banner"
        >
          <ShieldAlert size={18} strokeWidth={1.5} aria-hidden="true" />
          <div>
            <strong>{t("此项目来自外部，尚未信任")}</strong>
            <p>
              {t(
                "LaTeX 编译可读写项目外的文件：不可信的 .tex 可能读取你的私密文件并写进 PDF，或在任意位置写文件。只有确认来源可靠才选择信任。",
              )}
            </p>
          </div>
          <button
            className="btn btn-primary"
            onClick={() => void confirmTrust()}
            data-testid="latex-trust-button"
          >
            {t("信任此项目")}
          </button>
        </div>
      )}
      {tools &&
        createPortal(
          <div className="latex-compile-row">
            <button
              className="btn btn-primary"
              disabled={
                !trust?.trusted ||
                Boolean(compiling) ||
                updatingFiles ||
                !mainFile
              }
              title={
                mainFile ? t("完整编译 {file}", { file: mainFile }) : t("编译")
              }
              onClick={() => void compile()}
              data-testid="latex-compile"
            >
              {t("编译")}
            </button>
            <button
              className="btn"
              popoverTarget="compile-options"
              title={t("编译选项")}
              aria-label={t("编译选项")}
            >
              <ChevronDown size={15} />
            </button>
            <div id="compile-options" popover="auto">
              <label
                className="latex-cache-toggle"
                title={t("支持 USTC 正文章节，其他情况自动预览全稿")}
              >
                <input
                  type="checkbox"
                  checked={single}
                  onChange={(e) => setSingle(e.target.checked)}
                />
                {t("优先本章")}
              </label>

              <label className="latex-cache-toggle">
                <input
                  type="checkbox"
                  checked={onlyCached}
                  onChange={(event) => setOnlyCached(event.target.checked)}
                  disabled={Boolean(compiling) || updatingFiles}
                  data-testid="latex-only-cached"
                />
                {t("仅使用本地缓存")}
              </label>
            </div>
            <label className="latex-cache-toggle">
              <input
                type="checkbox"
                data-testid="latex-live"
                disabled={!trust?.trusted || !mainFile}
                checked={live}
                onChange={(e) => setLive(e.target.checked)}
              />
              {t("实时预览")}
            </label>
            {compiling && (
              <button className="btn" onClick={stop} data-testid="latex-stop">
                {t("停止")}
              </button>
            )}
          </div>,
          tools,
        )}
      {result?.readOutsideProject && (outside.length > 0 || !fonts.length) && (
        <div
          className="latex-outside-warning"
          role="alert"
          data-testid="latex-outside-warning"
        >
          <strong>{t("编译读取了项目外的文件")}</strong>
          <ul>
            {outside.map((item) => (
              <li key={item}>{item}</li>
            ))}
          </ul>
          <p>{t("如果这不是你预期的，请不要继续信任此项目。")}</p>
        </div>
      )}
      <footer className="latex-footer">
        <div className="source-status" ref={setStatus} />
        <button
          title={t("编译日志")}
          aria-expanded={drawer === "log"}
          disabled={!result}
          onClick={() => toggle("log")}
        >
          {" "}
          <span
            role="status"
            data-testid="latex-compile-status"
            data-status={compiling ? "running" : (result?.status ?? "idle")}
          >
            {compiling
              ? [
                  tm(stage),
                  last.current.has(quick)
                    ? t("{n} 秒（上次 {last} 秒）", {
                        n: elapsed,
                        last: last.current.get(quick),
                      })
                    : t("{n} 秒", { n: elapsed }),
                ].join(" · ")
              : result
                ? quick
                  ? t("草稿 · {status}", { status: describe(result) })
                  : describe(result)
                : trust?.trusted
                  ? mainFile
                    ? t("尚未编译")
                    : updatingFiles
                      ? t("正在读取项目文件…")
                      : t("请选择主文件")
                  : ""}
          </span>
        </button>
        {result && (
          <>
            <button
              aria-expanded={drawer === "issues"}
              onClick={() => toggle("issues")}
            >
              {t("诊断 {n}", { n: result.diagnostics.length })}
            </button>
            <button
              aria-expanded={drawer === "fonts"}
              onClick={() => toggle("fonts")}
            >
              {t("字体 {n}", { n: fonts.length })}
            </button>
          </>
        )}
      </footer>
      {drawer && result && (
        <section className="latex-drawer">
          <div className="drawer-title">
            {drawer === "issues"
              ? t("编译诊断")
              : drawer === "fonts"
                ? t("系统字体")
                : result.truncated
                  ? t("编译日志（末尾）")
                  : t("编译日志")}
            <button
              aria-label={t("关闭面板")}
              onClick={() => setDrawer(undefined)}
            >
              ×
            </button>
          </div>
          {drawer === "log" && (
            <pre>
              {result.log ||
                (result.message && tm(result.message)) ||
                describe(result)}
            </pre>
          )}
          {drawer === "fonts" && (
            <div className="latex-fonts">
              {fonts.length
                ? fonts.map((f) => <div key={f}>{f}</div>)
                : t("未检测到系统字体")}
            </div>
          )}
          {drawer === "issues" && (
            <div className="latex-diagnostics" data-testid="latex-diagnostics">
              {!result.diagnostics.length && t("未发现问题")}
              <ul>
                {result.diagnostics.map(
                  ({ severity, message, location }, index) => {
                    const content = (
                      <>
                        <strong className="latex-diagnostic-severity">
                          {severity === "error" ? t("错误") : t("警告")}
                        </strong>
                        <span className="latex-diagnostic-message">
                          {tm(message)}
                        </span>
                        {location && (
                          <span className="latex-diagnostic-location">
                            {location.relativePath}:{location.line}
                          </span>
                        )}
                      </>
                    );
                    return (
                      <li key={index} data-severity={severity}>
                        {location && sourcePaths.has(location.relativePath) ? (
                          <button
                            className="latex-diagnostic"
                            type="button"
                            data-testid="latex-diagnostic-jump"
                            data-path={location.relativePath}
                            data-line={location.line}
                            onClick={() => {
                              onJumpToSource(location);
                              setDrawer(undefined);
                            }}
                          >
                            {content}
                          </button>
                        ) : (
                          <div className="latex-diagnostic">{content}</div>
                        )}
                      </li>
                    );
                  },
                )}
              </ul>
            </div>
          )}
        </section>
      )}
      {error && (
        <p
          className="project-error"
          role="alert"
          data-testid="latex-panel-error"
        >
          {tm(error)}
        </p>
      )}
    </div>
  );
}
