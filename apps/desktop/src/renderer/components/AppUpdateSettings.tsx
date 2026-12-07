import type {
  AppInstallMode,
  AppUpdatePrefsPatch,
  AppUpdateState,
} from "@wordhub/contracts";
import {
  Download,
  ExternalLink,
  Loader2,
  RefreshCw,
  RotateCcw,
} from "lucide-react";
import { useEffect, useState } from "react";
import { cleanIpcError } from "../lib/errors";
import { useWorkbench } from "../state/store";
import { formatBytes } from "./LatexEngineSettings";

const INSTALL_MODE_LABEL: Record<AppInstallMode, string> = {
  nsis: "安装版",
  portable: "便携版",
  dev: "开发模式",
};

function formatTimestamp(iso?: string): string | undefined {
  if (!iso) return undefined;
  try {
    const date = new Date(iso);
    if (Number.isNaN(date.getTime())) return undefined;
    return date.toLocaleString("zh-CN", { hour12: false });
  } catch {
    return undefined;
  }
}

function pushUpdateState(state: AppUpdateState): void {
  useWorkbench.getState().handleEvent({
    type: "app.update",
    payload: state,
  });
}

function describeStatus(state: AppUpdateState): string {
  const checkedAt = formatTimestamp(state.checkedAt);
  switch (state.status) {
    case "idle":
      return state.installMode === "dev"
        ? "开发模式不从 GitHub 自动拉取更新"
        : "尚未检查更新";
    case "checking":
      return "正在检查更新…";
    case "not-available":
      return checkedAt
        ? `已是最新版本 · 上次检查 ${checkedAt}`
        : "已是最新版本";
    case "available": {
      const releaseDate = formatTimestamp(state.releaseDate);
      return releaseDate
        ? `发现新版本 v${state.availableVersion} · ${releaseDate}`
        : `发现新版本 v${state.availableVersion}`;
    }
    case "downloading":
      return `正在下载 v${state.availableVersion ?? ""}…`;
    case "downloaded":
      return `v${state.availableVersion ?? ""} 已下载就绪`;
    case "error":
      return checkedAt ? `更新检查异常 · ${checkedAt}` : "检查或下载更新失败";
  }
}

export function AppUpdateSettings() {
  const state = useWorkbench((s) => s.appUpdate);
  const worker = useWorkbench((s) => s.worker);
  const [busy, setBusy] = useState(false);
  const [actionError, setActionError] = useState<string>();

  useEffect(() => {
    if (state || !window.wordhub) return;
    void window.wordhub
      .invoke("app.updateState", undefined)
      .then((next) => pushUpdateState(next))
      .catch(() => undefined);
  }, [state]);

  const runAction = async (fn: () => Promise<AppUpdateState | undefined>) => {
    if (!window.wordhub) return;
    setActionError(undefined);
    setBusy(true);
    try {
      const next = await fn();
      if (next) pushUpdateState(next);
    } catch (cause) {
      setActionError(cleanIpcError(cause));
    } finally {
      setBusy(false);
    }
  };

  const openReleasePage = async () => {
    if (!window.wordhub) return;
    setActionError(undefined);
    setBusy(true);
    try {
      await window.wordhub.invoke("app.openReleasePage", {
        version: state?.availableVersion,
      });
    } catch (cause) {
      setActionError(cleanIpcError(cause));
    } finally {
      setBusy(false);
    }
  };

  const updatePrefs = async (patch: AppUpdatePrefsPatch) => {
    await runAction(() => window.wordhub.invoke("app.setUpdatePrefs", patch));
  };

  const installUpdate = async () => {
    if (!window.wordhub) return;
    setActionError(undefined);
    setBusy(true);
    try {
      await window.wordhub.invoke("app.installUpdate", undefined);
    } catch (cause) {
      setActionError(cleanIpcError(cause));
      setBusy(false);
    }
  };

  if (!state) {
    return (
      <section className="panel-section" data-testid="app-update">
        <h2>软件更新</h2>
        <p className="section-note">正在读取版本信息…</p>
      </section>
    );
  }

  const percent = state.progress
    ? Math.min(100, Math.max(0, Math.round(state.progress.percent)))
    : 0;
  const errorMessage = actionError ?? state.error;

  return (
    <section className="panel-section" data-testid="app-update">
      <h2>软件更新</h2>
      <div className="field">
        <div className="field-label">
          <strong>当前版本</strong>
          <span>通过 GitHub Releases 检查与分发安装包。</span>
        </div>
        <div className="update-version-row">
          <span className="mono">v{state.currentVersion}</span>
          <span className="update-mode-badge" data-testid="app-update-mode">
            {INSTALL_MODE_LABEL[state.installMode]}
          </span>
        </div>
      </div>

      <div className="field">
        <div className="field-label">
          <strong>更新状态</strong>
          <span>检测到新版后由你确认下载与重启安装。</span>
        </div>
        <div className="latex-engine-body">
          <div className="latex-engine-line">
            <span data-testid="app-update-status">{describeStatus(state)}</span>
            <div className="update-actions">
              {(state.status === "idle" ||
                state.status === "not-available" ||
                state.status === "error") && (
                <>
                  <button
                    type="button"
                    className="btn btn-primary"
                    disabled={busy || state.installMode === "dev"}
                    onClick={() =>
                      void runAction(() =>
                        window.wordhub.invoke("app.checkForUpdates", undefined),
                      )
                    }
                    data-testid="app-update-check"
                  >
                    <RefreshCw size={14} strokeWidth={1.5} />
                    <span>检查更新</span>
                  </button>
                  <button
                    type="button"
                    className="btn"
                    disabled={busy}
                    onClick={() => void openReleasePage()}
                    data-testid="app-update-open-release"
                  >
                    <ExternalLink size={14} strokeWidth={1.5} />
                    <span>打开发布页</span>
                  </button>
                </>
              )}

              {state.status === "checking" && (
                <button type="button" className="btn" disabled>
                  <Loader2 size={14} strokeWidth={1.5} className="spin" />
                  <span>正在检查…</span>
                </button>
              )}

              {state.status === "available" && state.canAutoUpdate && (
                <>
                  <button
                    type="button"
                    className="btn btn-primary"
                    disabled={busy}
                    onClick={() =>
                      void runAction(() =>
                        window.wordhub.invoke("app.downloadUpdate", undefined),
                      )
                    }
                    data-testid="app-update-download"
                  >
                    <Download size={14} strokeWidth={1.5} />
                    <span>下载更新</span>
                  </button>
                  <button
                    type="button"
                    className="btn"
                    disabled={busy}
                    onClick={() => void openReleasePage()}
                    data-testid="app-update-open-release"
                  >
                    <ExternalLink size={14} strokeWidth={1.5} />
                    <span>打开发布页</span>
                  </button>
                </>
              )}

              {state.status === "available" && !state.canAutoUpdate && (
                <button
                  type="button"
                  className="btn btn-primary"
                  disabled={busy}
                  onClick={() => void openReleasePage()}
                  data-testid="app-update-open-release"
                >
                  <ExternalLink size={14} strokeWidth={1.5} />
                  <span>前往下载新版</span>
                </button>
              )}

              {state.status === "downloading" && (
                <button
                  type="button"
                  className="btn"
                  disabled={busy}
                  onClick={() =>
                    void runAction(() =>
                      window.wordhub.invoke(
                        "app.cancelUpdateDownload",
                        undefined,
                      ),
                    )
                  }
                  data-testid="app-update-cancel"
                >
                  取消
                </button>
              )}

              {state.status === "downloaded" && (
                <>
                  <button
                    type="button"
                    className="btn btn-primary"
                    disabled={busy || worker === "busy"}
                    onClick={() => void installUpdate()}
                    data-testid="app-update-install"
                  >
                    <RotateCcw size={14} strokeWidth={1.5} />
                    <span>重启并安装</span>
                  </button>
                  <button
                    type="button"
                    className="btn"
                    disabled={busy}
                    onClick={() => void openReleasePage()}
                    data-testid="app-update-open-release"
                  >
                    <ExternalLink size={14} strokeWidth={1.5} />
                    <span>打开发布页</span>
                  </button>
                </>
              )}
            </div>
          </div>

          {state.status === "downloading" && (
            <div className="latex-progress-wrap">
              <div
                className="latex-progress"
                role="progressbar"
                aria-valuemin={0}
                aria-valuemax={100}
                aria-valuenow={percent}
                data-testid="app-update-progress"
              >
                <span style={{ width: `${percent}%` }} />
              </div>
              <span className="latex-progress-text">
                {state.progress && state.progress.total > 0
                  ? `${percent}% · ${formatBytes(state.progress.transferred)} / ${formatBytes(state.progress.total)} (${formatBytes(state.progress.bytesPerSecond)}/s)`
                  : "准备下载…"}
              </span>
            </div>
          )}

          {state.status === "available" && !state.canAutoUpdate && (
            <p className="section-note update-note-inline">
              当前为便携版（ZIP 解压运行），不支持应用内覆盖安装，请前往 GitHub
              Releases 下载新版本压缩包或安装包。
            </p>
          )}

          {state.status === "downloaded" && worker === "busy" && (
            <p className="section-note update-note-inline is-error">
              当前有正在运行的写作任务，请等待完成或中止后再重启安装。
            </p>
          )}

          {state.status === "downloaded" && (
            <p className="section-note update-note-inline">
              安装包已通过 SHA-512 校验；因当前安装包尚未签名，安装程序启动时
              Windows SmartScreen 可能提示确认，选择“仍要运行”即可。
            </p>
          )}

          {state.releaseNotes && (
            <div className="update-notes-box" data-testid="app-update-notes">
              <strong>更新说明</strong>
              <pre className="update-notes">{state.releaseNotes}</pre>
            </div>
          )}
        </div>
      </div>

      <div className="field">
        <div className="field-label">
          <strong>更新偏好</strong>
          <span>控制启动自动检查与预发布通道。</span>
        </div>
        <div className="update-prefs">
          <label className="toggle-row">
            <input
              type="checkbox"
              checked={state.autoCheckOnStartup}
              disabled={busy}
              onChange={(event) =>
                void updatePrefs({ autoCheckOnStartup: event.target.checked })
              }
              data-testid="app-update-auto-check"
            />
            <span>启动时自动检查更新</span>
          </label>
          <label className="toggle-row">
            <input
              type="checkbox"
              checked={state.allowPrerelease}
              disabled={busy}
              onChange={(event) =>
                void updatePrefs({ allowPrerelease: event.target.checked })
              }
              data-testid="app-update-prerelease"
            />
            <span>接收预发布版（alpha / beta）更新</span>
          </label>
        </div>
      </div>

      {errorMessage && (
        <p
          className="project-error"
          role="alert"
          data-testid="app-update-error"
        >
          {errorMessage}
        </p>
      )}
    </section>
  );
}
