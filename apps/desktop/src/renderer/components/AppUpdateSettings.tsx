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
import { m, t, tm } from "../../i18n";
import { formatTimestamp } from "../../i18n/format";

const INSTALL_MODE_LABEL: Record<AppInstallMode, string> = {
  nsis: m("安装版"),
  portable: m("便携版"),
  dev: m("开发模式"),
};

function timestamp(iso?: string): string | undefined {
  return iso && !Number.isNaN(Date.parse(iso))
    ? formatTimestamp(iso)
    : undefined;
}

function pushUpdateState(state: AppUpdateState): void {
  useWorkbench.getState().handleEvent({
    type: "app.update",
    payload: state,
  });
}

function describeStatus(state: AppUpdateState): string {
  const checkedAt = timestamp(state.checkedAt);
  switch (state.status) {
    case "idle":
      return state.installMode === "dev"
        ? t("开发模式不从 GitHub 自动拉取更新")
        : t("尚未检查更新");
    case "checking":
      return t("正在检查更新…");
    case "not-available":
      return checkedAt
        ? t("已是最新版本 · 上次检查 {time}", { time: checkedAt })
        : t("已是最新版本");
    case "available": {
      const releaseDate = timestamp(state.releaseDate);
      return releaseDate
        ? t("发现新版本 v{version} · {date}", {
            version: state.availableVersion,
            date: releaseDate,
          })
        : t("发现新版本 v{version}", {
            version: state.availableVersion,
          });
    }
    case "downloading":
      return t("正在下载 v{version}…", {
        version: state.availableVersion ?? "",
      });
    case "downloaded":
      return t("v{version} 已下载就绪", {
        version: state.availableVersion ?? "",
      });
    case "error":
      return checkedAt
        ? t("更新检查异常 · {time}", { time: checkedAt })
        : t("检查或下载更新失败");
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
        <h2>{t("软件更新")}</h2>
        <p className="section-note">{t("正在读取版本信息…")}</p>
      </section>
    );
  }

  const percent = state.progress
    ? Math.min(100, Math.max(0, Math.round(state.progress.percent)))
    : 0;
  const errorMessage = actionError ?? state.error;

  return (
    <section className="panel-section" data-testid="app-update">
      <h2>{t("软件更新")}</h2>
      <div className="field">
        <div className="field-label">
          <strong>{t("当前版本")}</strong>
          <span>{t("通过 GitHub Releases 检查与分发安装包。")}</span>
        </div>
        <div className="update-version-row">
          <span className="mono">v{state.currentVersion}</span>
          <span className="update-mode-badge" data-testid="app-update-mode">
            {t(INSTALL_MODE_LABEL[state.installMode])}
          </span>
        </div>
      </div>

      <div className="field">
        <div className="field-label">
          <strong>{t("更新状态")}</strong>
          <span>{t("检测到新版后由你确认下载与重启安装。")}</span>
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
                    className="btn"
                    disabled={busy || state.installMode === "dev"}
                    onClick={() =>
                      void runAction(() =>
                        window.wordhub.invoke("app.checkForUpdates", undefined),
                      )
                    }
                    data-testid="app-update-check"
                  >
                    <RefreshCw size={14} strokeWidth={1.5} />
                    <span>{t("检查更新")}</span>
                  </button>
                  <button
                    type="button"
                    className="btn"
                    disabled={busy}
                    onClick={() => void openReleasePage()}
                    data-testid="app-update-open-release"
                  >
                    <ExternalLink size={14} strokeWidth={1.5} />
                    <span>{t("打开发布页")}</span>
                  </button>
                </>
              )}

              {state.status === "checking" && (
                <button type="button" className="btn" disabled>
                  <Loader2 size={14} strokeWidth={1.5} className="spin" />
                  <span>{t("正在检查…")}</span>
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
                    <span>{t("下载更新")}</span>
                  </button>
                  <button
                    type="button"
                    className="btn"
                    disabled={busy}
                    onClick={() => void openReleasePage()}
                    data-testid="app-update-open-release"
                  >
                    <ExternalLink size={14} strokeWidth={1.5} />
                    <span>{t("打开发布页")}</span>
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
                  <span>{t("前往下载新版")}</span>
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
                  {t("取消")}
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
                    <span>{t("重启并安装")}</span>
                  </button>
                  <button
                    type="button"
                    className="btn"
                    disabled={busy}
                    onClick={() => void openReleasePage()}
                    data-testid="app-update-open-release"
                  >
                    <ExternalLink size={14} strokeWidth={1.5} />
                    <span>{t("打开发布页")}</span>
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
                  : t("准备下载…")}
              </span>
            </div>
          )}

          {state.status === "available" && !state.canAutoUpdate && (
            <p className="section-note">
              {t(
                "当前为便携版（ZIP 解压运行），不支持应用内覆盖安装，请前往 GitHub Releases 下载新版本压缩包或安装包。",
              )}
            </p>
          )}

          {state.status === "downloaded" && worker === "busy" && (
            <p className="section-note is-error">
              {t("当前有正在运行的写作任务，请等待完成或中止后再重启安装。")}
            </p>
          )}

          {state.status === "downloaded" && (
            <p className="section-note">
              {t(
                "安装包已通过 SHA-512 校验；因当前安装包尚未签名，安装程序启动时 Windows SmartScreen 可能提示确认，选择“仍要运行”即可。",
              )}
            </p>
          )}

          {state.releaseNotes && (
            <div className="update-notes-box" data-testid="app-update-notes">
              <strong>{t("更新说明")}</strong>
              <pre className="update-notes">{state.releaseNotes}</pre>
            </div>
          )}
        </div>
      </div>

      <div className="field">
        <div className="field-label">
          <strong>{t("更新偏好")}</strong>
          <span>{t("控制启动自动检查与预发布通道。")}</span>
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
            <span>{t("启动时自动检查更新")}</span>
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
            <span>{t("接收预发布版（alpha / beta）更新")}</span>
          </label>
        </div>
      </div>

      {errorMessage && (
        <p
          className="project-error"
          role="alert"
          data-testid="app-update-error"
        >
          {tm(errorMessage)}
        </p>
      )}
    </section>
  );
}
