import { randomUUID } from "node:crypto";
import { existsSync as nodeExistsSync } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import path from "node:path";
import { replaceFile } from "@wordhub/store";
import type {
  AppInstallMode,
  AppUpdatePrefsPatch,
  AppUpdateState,
} from "@wordhub/contracts";
import type {
  AppUpdater,
  CancellationToken,
  ProgressInfo,
  UpdateInfo,
} from "electron-updater";
import { m } from "../i18n";

export const RELEASES_BASE_URL = "https://github.com/xqzh268/WordHub/releases";

const VALID_TAG_VERSION_RE = /^[0-9A-Za-z][0-9A-Za-z._-]*$/;
const DEFAULT_STARTUP_DELAY_MS = 8000;
const PROGRESS_EMIT_INTERVAL_MS = 150;

export interface UpdaterLogger {
  info(message?: unknown): void;
  warn(message?: unknown): void;
  error(message?: unknown): void;
  debug?(message: string): void;
}

export interface UpdaterCancellationToken {
  readonly cancelled?: boolean;
  cancel(): void;
}

export interface UpdaterAdapter {
  autoDownload: boolean;
  autoInstallOnAppQuit: boolean;
  autoRunAppAfterInstall: boolean;
  allowPrerelease: boolean;
  allowDowngrade: boolean;
  logger: UpdaterLogger | null;
  on(event: "checking-for-update", listener: () => void): unknown;
  on(event: "update-available", listener: (info: UpdateInfo) => void): unknown;
  on(
    event: "update-not-available",
    listener: (info: UpdateInfo) => void,
  ): unknown;
  on(
    event: "download-progress",
    listener: (info: ProgressInfo) => void,
  ): unknown;
  on(event: "update-downloaded", listener: (info: UpdateInfo) => void): unknown;
  on(event: "error", listener: (error: Error) => void): unknown;
  removeListener(event: string, listener: (...args: never[]) => void): unknown;
  checkForUpdates(): Promise<unknown>;
  downloadUpdate(
    cancellationToken?: UpdaterCancellationToken,
  ): Promise<string[]>;
  quitAndInstall(isSilent?: boolean, isForceRunAfter?: boolean): void;
  createCancellationToken(): UpdaterCancellationToken;
}

export interface AppUpdaterServiceOptions {
  currentVersion: string;
  isPackaged: boolean;
  execPath: string;
  getUserDataDir: () => string;
  platform?: NodeJS.Platform;
  disableAutoCheck?: boolean;
  emit: (state: AppUpdateState) => void;
  beforeQuitAndInstall?: () => void;
  isBusy?: () => boolean;
  loadAdapter?: () => UpdaterAdapter;
  existsSync?: (targetPath: string) => boolean;
  openExternal: (url: string) => Promise<void>;
  startupDelayMs?: number;
}

interface PersistedUpdatePrefs {
  allowPrerelease?: boolean;
  autoCheckOnStartup?: boolean;
}

const require = createRequire(import.meta.url);

function loadElectronUpdater(): {
  autoUpdater: AppUpdater;
  CancellationToken: new () => CancellationToken;
} {
  return require("electron-updater") as {
    autoUpdater: AppUpdater;
    CancellationToken: new () => CancellationToken;
  };
}

function createDefaultAdapter(): UpdaterAdapter {
  const { autoUpdater, CancellationToken } = loadElectronUpdater();
  return {
    get autoDownload() {
      return autoUpdater.autoDownload;
    },
    set autoDownload(value: boolean) {
      autoUpdater.autoDownload = value;
    },
    get autoInstallOnAppQuit() {
      return autoUpdater.autoInstallOnAppQuit;
    },
    set autoInstallOnAppQuit(value: boolean) {
      autoUpdater.autoInstallOnAppQuit = value;
    },
    get autoRunAppAfterInstall() {
      return autoUpdater.autoRunAppAfterInstall;
    },
    set autoRunAppAfterInstall(value: boolean) {
      autoUpdater.autoRunAppAfterInstall = value;
    },
    get allowPrerelease() {
      return autoUpdater.allowPrerelease;
    },
    set allowPrerelease(value: boolean) {
      autoUpdater.allowPrerelease = value;
    },
    get allowDowngrade() {
      return autoUpdater.allowDowngrade;
    },
    set allowDowngrade(value: boolean) {
      autoUpdater.allowDowngrade = value;
    },
    get logger() {
      return autoUpdater.logger;
    },
    set logger(value: UpdaterLogger | null) {
      autoUpdater.logger = value;
    },
    on(event: string, listener: (...args: never[]) => void) {
      return autoUpdater.on(
        event as
          | "checking-for-update"
          | "update-available"
          | "update-not-available"
          | "download-progress"
          | "update-downloaded"
          | "error",
        listener as never,
      );
    },
    removeListener(event: string, listener: (...args: never[]) => void) {
      return autoUpdater.removeListener(event as never, listener as never);
    },
    checkForUpdates() {
      return autoUpdater.checkForUpdates();
    },
    downloadUpdate(cancellationToken?: UpdaterCancellationToken) {
      return autoUpdater.downloadUpdate(
        cancellationToken as CancellationToken | undefined,
      );
    },
    quitAndInstall(isSilent?: boolean, isForceRunAfter?: boolean) {
      autoUpdater.quitAndInstall(isSilent, isForceRunAfter);
    },
    createCancellationToken() {
      return new CancellationToken();
    },
  };
}

export function isPrereleaseVersion(version: string): boolean {
  const trimmed = version.trim().replace(/^v/i, "");
  const withoutBuild = trimmed.split("+")[0] ?? "";
  return withoutBuild.includes("-");
}

export function releaseUrlForVersion(version?: string): string {
  if (!version) return RELEASES_BASE_URL;
  const cleaned = version.trim().replace(/^v/i, "");
  if (!cleaned || !VALID_TAG_VERSION_RE.test(cleaned)) return RELEASES_BASE_URL;
  return `${RELEASES_BASE_URL}/tag/v${cleaned}`;
}

export function detectInstallMode(input: {
  isPackaged: boolean;
  platform: NodeJS.Platform;
  execPath: string;
  existsSync?: (targetPath: string) => boolean;
}): AppInstallMode {
  if (!input.isPackaged) return "dev";
  if (input.platform === "win32") {
    const exists = input.existsSync ?? nodeExistsSync;
    const uninstallerPath = path.join(
      path.dirname(input.execPath),
      "Uninstall WordHub.exe",
    );
    return exists(uninstallerPath) ? "nsis" : "portable";
  }
  return "portable";
}

function htmlToPlainText(value: string): string {
  return value
    .replace(/\r\n/g, "\n")
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/(p|div|li|h[1-6])>/gi, "\n")
    .replace(/<li[^>]*>/gi, "• ")
    .replace(/<[^>]+>/g, "")
    .replace(/&amp;/gi, "&")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&nbsp;/gi, " ")
    .split("\n")
    .map((line) => line.trimEnd())
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

export function normalizeReleaseNotes(
  raw: UpdateInfo["releaseNotes"],
): string | undefined {
  if (!raw) return undefined;
  if (typeof raw === "string") {
    const plain = htmlToPlainText(raw);
    return plain || undefined;
  }
  if (Array.isArray(raw)) {
    const parts = raw
      .map((entry) => {
        const version = entry.version?.trim().replace(/^v/i, "");
        const body = entry.note ? htmlToPlainText(entry.note) : "";
        if (!version && !body) return "";
        if (!version) return body;
        if (!body) return `v${version}`;
        return `v${version}\n${body}`;
      })
      .filter(Boolean);
    const joined = parts.join("\n\n").trim();
    return joined || undefined;
  }
  return undefined;
}

export function formatUpdateError(
  error: unknown,
  allowPrerelease: boolean,
): string {
  const message =
    error instanceof Error ? error.message : String(error ?? "").trim();
  if (
    /404|No published versions on GitHub|ERR_UPDATER_INVALID_RELEASE_FEED|Cannot find latest/i.test(
      message,
    )
  ) {
    return allowPrerelease
      ? m("未在 GitHub Releases 找到可用的发布版本或更新清单（latest.yml）")
      : m(
          "未在 GitHub Releases 找到可用的正式发布版本（如仅发布了预发布版，可勾选“接收预发布版”后再试）",
        );
  }
  if (
    /ENOTFOUND|ETIMEDOUT|ECONNREFUSED|ECONNRESET|ERR_CONNECTION|net::ERR_|socket hang up|fetch failed/i.test(
      message,
    )
  ) {
    return m("无法连接到 GitHub 检查更新，请检查网络或代理设置后重试");
  }
  if (/sha512|checksum|integrity/i.test(message)) {
    return m(
      "安装包校验失败（SHA-512 不匹配），已取消安装，请重新下载或前往 GitHub Releases 手动获取",
    );
  }
  return message || m("检查或下载更新失败");
}

function isCancelledError(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error ?? "");
  return /cancel/i.test(message);
}

const updaterLogger: UpdaterLogger = {
  info: (message) => console.error("[wordhub-updater]", message),
  warn: (message) => console.error("[wordhub-updater:warn]", message),
  error: (message) => console.error("[wordhub-updater:error]", message),
};

export class AppUpdaterService {
  private readonly installMode: AppInstallMode;
  private readonly hasCustomAdapter: boolean;
  private readonly loadAdapterFn: () => UpdaterAdapter;
  private readonly startupDelayMs: number;
  private state: AppUpdateState;
  private adapter: UpdaterAdapter | null = null;
  private boundListeners: Array<{
    event: string;
    listener: (...args: never[]) => void;
  }> = [];
  private startupTimer: ReturnType<typeof setTimeout> | null = null;
  private activeToken: UpdaterCancellationToken | null = null;
  private cancelling = false;
  private silentCheck = false;
  private activeOperation: "check" | "download" | null = null;
  private lastProgressEmitAt = 0;

  constructor(private readonly options: AppUpdaterServiceOptions) {
    this.installMode = detectInstallMode({
      isPackaged: options.isPackaged,
      platform: options.platform ?? process.platform,
      execPath: options.execPath,
      existsSync: options.existsSync,
    });
    this.hasCustomAdapter = Boolean(options.loadAdapter);
    this.loadAdapterFn = options.loadAdapter ?? createDefaultAdapter;
    this.startupDelayMs = options.startupDelayMs ?? DEFAULT_STARTUP_DELAY_MS;
    this.state = {
      currentVersion: options.currentVersion,
      installMode: this.installMode,
      canAutoUpdate: this.installMode === "nsis",
      allowPrerelease: isPrereleaseVersion(options.currentVersion),
      autoCheckOnStartup: true,
      status: "idle",
      releaseUrl: RELEASES_BASE_URL,
    };
  }

  private prefsPath(): string {
    return path.join(this.options.getUserDataDir(), "update-prefs.json");
  }

  private async loadPrefs(): Promise<void> {
    try {
      const raw = await readFile(this.prefsPath(), "utf8");
      const parsed = JSON.parse(raw) as PersistedUpdatePrefs;
      if (typeof parsed.allowPrerelease === "boolean")
        this.state.allowPrerelease = parsed.allowPrerelease;
      if (typeof parsed.autoCheckOnStartup === "boolean")
        this.state.autoCheckOnStartup = parsed.autoCheckOnStartup;
    } catch {
      // 首次运行或配置损坏时使用默认偏好。
    }
  }

  private async savePrefs(): Promise<void> {
    const filePath = this.prefsPath();
    await mkdir(path.dirname(filePath), { recursive: true });
    const tmpPath = `${filePath}.${randomUUID()}.tmp`;
    const payload: PersistedUpdatePrefs = {
      allowPrerelease: this.state.allowPrerelease,
      autoCheckOnStartup: this.state.autoCheckOnStartup,
    };
    await writeFile(tmpPath, JSON.stringify(payload, null, 2), "utf8");
    await replaceFile(tmpPath, filePath);
  }

  getState(): AppUpdateState {
    return {
      ...this.state,
      progress: this.state.progress ? { ...this.state.progress } : undefined,
    };
  }

  private emitState(): void {
    this.options.emit(this.getState());
  }

  private ensureAdapter(): UpdaterAdapter {
    if (this.adapter) return this.adapter;
    const adapter = this.loadAdapterFn();
    adapter.autoDownload = false;
    adapter.autoInstallOnAppQuit = false;
    adapter.autoRunAppAfterInstall = true;
    adapter.allowPrerelease = this.state.allowPrerelease;
    // electron-updater 在设置 allowPrerelease 时可能附带开启 allowDowngrade，必须显式关闭降级。
    adapter.allowDowngrade = false;
    adapter.logger = updaterLogger;

    const add = <T extends (...args: never[]) => void>(
      event: string,
      listener: T,
    ) => {
      this.boundListeners.push({ event, listener });
      adapter.on(event as never, listener as never);
    };

    add("checking-for-update", () => {
      if (this.state.status !== "checking") {
        this.state = {
          ...this.state,
          status: "checking",
          error: undefined,
        };
        this.emitState();
      }
    });

    add("update-available", (info: UpdateInfo) => {
      this.state = {
        ...this.state,
        status: "available",
        availableVersion: info.version,
        releaseName: info.releaseName ?? undefined,
        releaseDate: info.releaseDate,
        releaseNotes: normalizeReleaseNotes(info.releaseNotes),
        releaseUrl: releaseUrlForVersion(info.version),
        progress: undefined,
        checkedAt: new Date().toISOString(),
        error: undefined,
      };
      this.emitState();
    });

    add("update-not-available", () => {
      this.state = {
        ...this.state,
        status: "not-available",
        availableVersion: undefined,
        releaseName: undefined,
        releaseDate: undefined,
        releaseNotes: undefined,
        releaseUrl: RELEASES_BASE_URL,
        progress: undefined,
        checkedAt: new Date().toISOString(),
        error: undefined,
      };
      this.emitState();
    });

    add("download-progress", (info: ProgressInfo) => {
      if (this.cancelling) return;
      const now = Date.now();
      const firstProgress =
        !this.state.progress || this.lastProgressEmitAt === 0;
      const done = info.percent >= 100;
      if (
        !firstProgress &&
        !done &&
        now - this.lastProgressEmitAt < PROGRESS_EMIT_INTERVAL_MS
      )
        return;
      this.lastProgressEmitAt = now;
      this.state = {
        ...this.state,
        status: "downloading",
        progress: {
          percent: Math.max(0, Math.min(100, info.percent)),
          transferred: info.transferred,
          total: info.total,
          bytesPerSecond: info.bytesPerSecond,
        },
        error: undefined,
      };
      this.emitState();
    });

    add("update-downloaded", (info: UpdateInfo) => {
      const total = this.state.progress?.total ?? 0;
      this.activeToken = null;
      this.cancelling = false;
      this.state = {
        ...this.state,
        status: "downloaded",
        availableVersion: info.version ?? this.state.availableVersion,
        releaseName: info.releaseName ?? this.state.releaseName,
        releaseDate: info.releaseDate ?? this.state.releaseDate,
        releaseNotes:
          normalizeReleaseNotes(info.releaseNotes) ?? this.state.releaseNotes,
        releaseUrl: releaseUrlForVersion(
          info.version ?? this.state.availableVersion,
        ),
        progress: total
          ? {
              percent: 100,
              transferred: total,
              total,
              bytesPerSecond: 0,
            }
          : undefined,
        error: undefined,
      };
      this.emitState();
    });

    add("error", (error: Error) => {
      if (this.cancelling && this.activeOperation === "download") return;
      if (this.silentCheck && this.activeOperation === "check") {
        console.error("[wordhub-updater] 静默检查更新失败", error);
        this.state = {
          ...this.state,
          status: "idle",
          error: undefined,
        };
        this.emitState();
        return;
      }
      this.state = {
        ...this.state,
        status: "error",
        progress: undefined,
        checkedAt:
          this.activeOperation === "check"
            ? new Date().toISOString()
            : this.state.checkedAt,
        error: formatUpdateError(error, this.state.allowPrerelease),
      };
      this.emitState();
    });

    this.adapter = adapter;
    return adapter;
  }

  async init(): Promise<void> {
    await this.loadPrefs();
    this.emitState();
    if (
      this.options.isPackaged &&
      !this.options.disableAutoCheck &&
      this.state.autoCheckOnStartup
    ) {
      if (this.startupTimer) clearTimeout(this.startupTimer);
      this.startupTimer = setTimeout(() => {
        this.startupTimer = null;
        void this.checkForUpdates({ silent: true });
      }, this.startupDelayMs);
      this.startupTimer.unref?.();
    }
  }

  dispose(): void {
    if (this.startupTimer) {
      clearTimeout(this.startupTimer);
      this.startupTimer = null;
    }
    if (this.activeToken) {
      this.cancelling = true;
      this.activeToken.cancel();
      this.activeToken = null;
    }
    if (this.adapter) {
      for (const item of this.boundListeners)
        this.adapter.removeListener(item.event, item.listener);
      this.boundListeners = [];
    }
  }

  async setPrefs(patch: AppUpdatePrefsPatch): Promise<AppUpdateState> {
    if (typeof patch.allowPrerelease === "boolean")
      this.state.allowPrerelease = patch.allowPrerelease;
    if (typeof patch.autoCheckOnStartup === "boolean") {
      this.state.autoCheckOnStartup = patch.autoCheckOnStartup;
      if (!patch.autoCheckOnStartup && this.startupTimer) {
        clearTimeout(this.startupTimer);
        this.startupTimer = null;
      }
    }
    if (this.adapter) {
      this.adapter.allowPrerelease = this.state.allowPrerelease;
      this.adapter.allowDowngrade = false;
    }
    await this.savePrefs();
    this.emitState();
    return this.getState();
  }

  async checkForUpdates(options?: {
    silent?: boolean;
  }): Promise<AppUpdateState> {
    const silent = Boolean(options?.silent);
    if (this.state.status === "checking" || this.state.status === "downloading")
      return this.getState();

    if (this.installMode === "dev" && !this.hasCustomAdapter) {
      if (!silent) {
        this.state = {
          ...this.state,
          checkedAt: new Date().toISOString(),
          error: undefined,
        };
        this.emitState();
      }
      return this.getState();
    }

    const adapter = this.ensureAdapter();
    adapter.allowPrerelease = this.state.allowPrerelease;
    adapter.allowDowngrade = false;
    this.silentCheck = silent;
    this.activeOperation = "check";
    this.state = {
      ...this.state,
      status: "checking",
      error: undefined,
    };
    this.emitState();

    try {
      await adapter.checkForUpdates();
    } catch (error) {
      if (silent) {
        console.error("[wordhub-updater] 静默检查更新失败", error);
        if (this.state.status !== "idle" || this.state.error) {
          this.state = {
            ...this.state,
            status: "idle",
            error: undefined,
          };
          this.emitState();
        }
      } else if (this.state.status !== "error") {
        this.state = {
          ...this.state,
          status: "error",
          checkedAt: new Date().toISOString(),
          error: formatUpdateError(error, this.state.allowPrerelease),
        };
        this.emitState();
      }
    } finally {
      this.silentCheck = false;
      this.activeOperation = null;
    }
    return this.getState();
  }

  async downloadUpdate(): Promise<AppUpdateState> {
    if (!this.state.canAutoUpdate)
      throw new Error(
        m("当前版本不支持应用内自动安装，请前往 GitHub Releases 手动下载"),
      );
    if (
      this.state.status === "downloading" ||
      this.state.status === "downloaded"
    )
      return this.getState();
    if (!this.state.availableVersion)
      throw new Error(m("当前没有可下载的更新，请先检查更新"));

    const adapter = this.ensureAdapter();
    const token = adapter.createCancellationToken();
    this.activeToken = token;
    this.cancelling = false;
    this.activeOperation = "download";
    this.lastProgressEmitAt = 0;
    this.state = {
      ...this.state,
      status: "downloading",
      progress: {
        percent: 0,
        transferred: 0,
        total: 0,
        bytesPerSecond: 0,
      },
      error: undefined,
    };
    this.emitState();

    try {
      await adapter.downloadUpdate(token);
    } catch (error) {
      if (this.cancelling || isCancelledError(error)) {
        this.state = {
          ...this.state,
          status: "available",
          progress: undefined,
          error: undefined,
        };
        this.emitState();
      } else {
        this.state = {
          ...this.state,
          status: "error",
          progress: undefined,
          error: formatUpdateError(error, this.state.allowPrerelease),
        };
        this.emitState();
      }
    } finally {
      this.activeToken = null;
      this.cancelling = false;
      this.activeOperation = null;
    }
    return this.getState();
  }

  cancelDownload(): AppUpdateState {
    if (this.state.status !== "downloading") return this.getState();
    this.cancelling = true;
    this.activeToken?.cancel();
    this.activeToken = null;
    this.state = {
      ...this.state,
      status: "available",
      progress: undefined,
      error: undefined,
    };
    this.emitState();
    return this.getState();
  }

  installUpdate(): { installing: boolean } {
    if (!this.state.canAutoUpdate)
      throw new Error(
        m("当前版本不支持应用内自动安装，请前往 GitHub Releases 手动下载"),
      );
    if (this.state.status !== "downloaded")
      throw new Error(m("更新包尚未下载完成，请先下载更新"));
    if (this.options.isBusy?.())
      throw new Error(
        m("当前有正在运行的写作任务，请等待完成或中止后再重启安装更新"),
      );
    const adapter = this.ensureAdapter();
    this.options.beforeQuitAndInstall?.();
    adapter.quitAndInstall(false, true);
    return { installing: true };
  }

  async openReleasePage(
    version?: string,
  ): Promise<{ opened: boolean; url: string }> {
    const url = releaseUrlForVersion(version ?? this.state.availableVersion);
    await this.options.openExternal(url);
    return { opened: true, url };
  }
}
