import { EventEmitter } from "node:events";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import type { AppUpdateState } from "@wordhub/contracts";
import type { ProgressInfo, UpdateInfo } from "electron-updater";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  AppUpdaterService,
  RELEASES_BASE_URL,
  type UpdaterAdapter,
  type UpdaterCancellationToken,
  type UpdaterLogger,
  detectInstallMode,
  formatUpdateError,
  isPrereleaseVersion,
  normalizeReleaseNotes,
  releaseUrlForVersion,
} from "./updater.js";

class MockCancellationToken implements UpdaterCancellationToken {
  cancelled = false;
  onCancel?: () => void;
  cancel(): void {
    this.cancelled = true;
    this.onCancel?.();
  }
}

class MockUpdaterAdapter extends EventEmitter implements UpdaterAdapter {
  autoDownload = true;
  autoInstallOnAppQuit = true;
  autoRunAppAfterInstall = true;
  allowPrerelease = false;
  allowDowngrade = true;
  logger: UpdaterLogger | null = null;
  checkCalls = 0;
  downloadCalls = 0;
  quitCalls: Array<{ isSilent?: boolean; isForceRunAfter?: boolean }> = [];
  nextCheckHandler?: (adapter: MockUpdaterAdapter) => Promise<void>;
  nextDownloadHandler?: (
    adapter: MockUpdaterAdapter,
    token?: UpdaterCancellationToken,
  ) => Promise<string[]>;
  lastToken?: MockCancellationToken;

  async checkForUpdates(): Promise<unknown> {
    this.checkCalls += 1;
    this.emit("checking-for-update");
    if (this.nextCheckHandler) {
      await this.nextCheckHandler(this);
      return null;
    }
    return null;
  }

  async downloadUpdate(token?: UpdaterCancellationToken): Promise<string[]> {
    this.downloadCalls += 1;
    if (this.nextDownloadHandler) {
      return await this.nextDownloadHandler(this, token);
    }
    return [];
  }

  quitAndInstall(isSilent?: boolean, isForceRunAfter?: boolean): void {
    this.quitCalls.push({ isSilent, isForceRunAfter });
  }

  createCancellationToken(): UpdaterCancellationToken {
    const token = new MockCancellationToken();
    this.lastToken = token;
    return token;
  }

  override removeListener(
    event: string,
    listener: (...args: never[]) => void,
  ): this {
    return super.removeListener(
      event,
      listener as (...args: unknown[]) => void,
    );
  }
}

function makeUpdateInfo(
  version: string,
  overrides: Partial<UpdateInfo> = {},
): UpdateInfo {
  return {
    version,
    files: [
      {
        url: `WordHub-${version}-win-x64-setup.exe`,
        sha512: "mock-sha512",
      },
    ],
    path: `WordHub-${version}-win-x64-setup.exe`,
    sha512: "mock-sha512",
    releaseDate: "2026-12-07T03:00:00.000Z",
    ...overrides,
  };
}

const tempDirs: string[] = [];

async function makeTempDir(): Promise<string> {
  const dir = await mkdtemp(path.join(os.tmpdir(), "wordhub-updater-test-"));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) await rm(dir, { recursive: true, force: true });
  }
});

describe("updater helpers", () => {
  it("detects dev, nsis, and portable install modes", () => {
    expect(
      detectInstallMode({
        isPackaged: false,
        platform: "win32",
        execPath: "C:\\WordHub\\WordHub.exe",
      }),
    ).toBe("dev");

    expect(
      detectInstallMode({
        isPackaged: true,
        platform: "win32",
        execPath:
          "C:\\Users\\Demo\\AppData\\Local\\Programs\\WordHub\\WordHub.exe",
        existsSync: (target) =>
          target ===
          "C:\\Users\\Demo\\AppData\\Local\\Programs\\WordHub\\Uninstall WordHub.exe",
      }),
    ).toBe("nsis");

    expect(
      detectInstallMode({
        isPackaged: true,
        platform: "win32",
        execPath: "D:\\Portable\\WordHub\\WordHub.exe",
        existsSync: () => false,
      }),
    ).toBe("portable");
  });

  it("identifies prerelease versions and builds safe release URLs", () => {
    expect(isPrereleaseVersion("0.1.0-alpha.0")).toBe(true);
    expect(isPrereleaseVersion("0.1.0+build.1")).toBe(false);
    expect(isPrereleaseVersion("0.1.0")).toBe(false);

    expect(releaseUrlForVersion()).toBe(RELEASES_BASE_URL);
    expect(releaseUrlForVersion("0.1.0-alpha.1")).toBe(
      `${RELEASES_BASE_URL}/tag/v0.1.0-alpha.1`,
    );
    expect(releaseUrlForVersion("v0.2.0")).toBe(
      `${RELEASES_BASE_URL}/tag/v0.2.0`,
    );
    expect(releaseUrlForVersion("https://evil.example/phish")).toBe(
      RELEASES_BASE_URL,
    );
    expect(releaseUrlForVersion("../admin")).toBe(RELEASES_BASE_URL);
  });

  it("normalizes HTML and array release notes into plain text", () => {
    expect(
      normalizeReleaseNotes(
        "<h2>变更</h2><ul><li>新增自动更新</li><li>修复 &amp; 优化</li></ul><p>详情见文档</p>",
      ),
    ).toBe("变更\n• 新增自动更新\n• 修复 & 优化\n详情见文档");

    expect(
      normalizeReleaseNotes([
        { version: "0.1.0-alpha.2", note: "<p>第二版</p>" },
        { version: "0.1.0-alpha.1", note: "<p>第一版</p>" },
      ]),
    ).toBe("v0.1.0-alpha.2\n第二版\n\nv0.1.0-alpha.1\n第一版");
  });

  it("formats update errors into readable Chinese hints", () => {
    expect(
      formatUpdateError(new Error("No published versions on GitHub"), false),
    ).toContain("正式发布版本");
    expect(formatUpdateError(new Error("HttpError: 404"), true)).toContain(
      "latest.yml",
    );
    expect(formatUpdateError(new Error("connect ETIMEDOUT"), false)).toContain(
      "无法连接到 GitHub",
    );
    expect(formatUpdateError(new Error("sha512 mismatch"), false)).toContain(
      "SHA-512",
    );
  });
});

describe("AppUpdaterService", () => {
  it("loads and persists update preferences and defaults allowPrerelease from version", async () => {
    const userData = await makeTempDir();
    const emitted: AppUpdateState[] = [];
    const service = new AppUpdaterService({
      currentVersion: "0.1.0-alpha.0",
      isPackaged: true,
      execPath: "C:\\WordHub\\WordHub.exe",
      existsSync: () => true,
      getUserDataDir: () => userData,
      disableAutoCheck: true,
      emit: (state) => emitted.push(state),
      openExternal: vi.fn(async () => undefined),
    });

    await service.init();
    expect(service.getState().allowPrerelease).toBe(true);
    expect(service.getState().autoCheckOnStartup).toBe(true);
    expect(emitted.at(-1)?.installMode).toBe("nsis");

    await service.setPrefs({
      allowPrerelease: false,
      autoCheckOnStartup: false,
    });
    const raw = JSON.parse(
      await readFile(path.join(userData, "update-prefs.json"), "utf8"),
    ) as { allowPrerelease: boolean; autoCheckOnStartup: boolean };
    expect(raw).toEqual({
      allowPrerelease: false,
      autoCheckOnStartup: false,
    });

    const reloaded = new AppUpdaterService({
      currentVersion: "0.1.0-alpha.0",
      isPackaged: true,
      execPath: "C:\\WordHub\\WordHub.exe",
      existsSync: () => true,
      getUserDataDir: () => userData,
      disableAutoCheck: true,
      emit: () => undefined,
      openExternal: vi.fn(async () => undefined),
    });
    await reloaded.init();
    expect(reloaded.getState().allowPrerelease).toBe(false);
    expect(reloaded.getState().autoCheckOnStartup).toBe(false);
    service.dispose();
    reloaded.dispose();
  });

  it("handles startup check silently when offline and skips when disabled", async () => {
    vi.useFakeTimers();
    try {
      const userData = await makeTempDir();
      const adapter = new MockUpdaterAdapter();
      adapter.nextCheckHandler = async (instance) => {
        const err = new Error("getaddrinfo ENOTFOUND github.com");
        instance.emit("error", err);
        throw err;
      };
      const service = new AppUpdaterService({
        currentVersion: "0.1.0-alpha.0",
        isPackaged: true,
        execPath: "C:\\WordHub\\WordHub.exe",
        existsSync: () => true,
        getUserDataDir: () => userData,
        emit: () => undefined,
        loadAdapter: () => adapter,
        openExternal: vi.fn(async () => undefined),
        startupDelayMs: 50,
      });

      await service.init();
      await vi.advanceTimersByTimeAsync(60);
      expect(adapter.checkCalls).toBe(1);
      expect(service.getState().status).toBe("idle");
      expect(service.getState().error).toBeUndefined();
      service.dispose();

      const disabledAdapter = new MockUpdaterAdapter();
      const disabledService = new AppUpdaterService({
        currentVersion: "0.1.0-alpha.0",
        isPackaged: true,
        execPath: "C:\\WordHub\\WordHub.exe",
        existsSync: () => true,
        getUserDataDir: () => userData,
        disableAutoCheck: true,
        emit: () => undefined,
        loadAdapter: () => disabledAdapter,
        openExternal: vi.fn(async () => undefined),
        startupDelayMs: 50,
      });
      await disabledService.init();
      await vi.advanceTimersByTimeAsync(60);
      expect(disabledAdapter.checkCalls).toBe(0);
      disabledService.dispose();
    } finally {
      vi.useRealTimers();
    }
  });

  it("runs manual check, download with progress, busy guard, and quitAndInstall", async () => {
    const userData = await makeTempDir();
    const adapter = new MockUpdaterAdapter();
    adapter.nextCheckHandler = async (instance) => {
      instance.emit(
        "update-available",
        makeUpdateInfo("0.1.0-alpha.1", {
          releaseNotes: "<p>修复打包问题</p>",
        }),
      );
    };
    adapter.nextDownloadHandler = async (instance) => {
      const progress: ProgressInfo = {
        percent: 50,
        transferred: 500,
        total: 1000,
        delta: 500,
        bytesPerSecond: 250,
      };
      instance.emit("download-progress", progress);
      instance.emit("update-downloaded", makeUpdateInfo("0.1.0-alpha.1"));
      return ["C:\\temp\\setup.exe"];
    };

    let busy = true;
    const beforeQuit = vi.fn();
    const openExternal = vi.fn(async () => undefined);
    const service = new AppUpdaterService({
      currentVersion: "0.1.0-alpha.0",
      isPackaged: true,
      execPath: "C:\\WordHub\\WordHub.exe",
      existsSync: () => true,
      getUserDataDir: () => userData,
      disableAutoCheck: true,
      emit: () => undefined,
      beforeQuitAndInstall: beforeQuit,
      isBusy: () => busy,
      loadAdapter: () => adapter,
      openExternal,
    });
    await service.init();

    const checked = await service.checkForUpdates();
    expect(checked.status).toBe("available");
    expect(checked.availableVersion).toBe("0.1.0-alpha.1");
    expect(checked.releaseNotes).toBe("修复打包问题");
    expect(adapter.allowDowngrade).toBe(false);

    const downloaded = await service.downloadUpdate();
    expect(downloaded.status).toBe("downloaded");
    expect(downloaded.progress?.percent).toBe(100);

    expect(() => service.installUpdate()).toThrow(/正在运行的写作任务/);
    expect(beforeQuit).not.toHaveBeenCalled();
    expect(adapter.quitCalls).toEqual([]);

    busy = false;
    expect(service.installUpdate()).toEqual({ installing: true });
    expect(beforeQuit).toHaveBeenCalledTimes(1);
    expect(adapter.quitCalls).toEqual([
      { isSilent: false, isForceRunAfter: true },
    ]);

    const opened = await service.openReleasePage();
    expect(opened).toEqual({
      opened: true,
      url: `${RELEASES_BASE_URL}/tag/v0.1.0-alpha.1`,
    });
    expect(openExternal).toHaveBeenCalledWith(
      `${RELEASES_BASE_URL}/tag/v0.1.0-alpha.1`,
    );
    service.dispose();
  });

  it("cancels active download and returns cleanly to available", async () => {
    const userData = await makeTempDir();
    const adapter = new MockUpdaterAdapter();
    adapter.nextCheckHandler = async (instance) => {
      instance.emit("update-available", makeUpdateInfo("0.2.0"));
    };
    adapter.nextDownloadHandler = (_instance, token) =>
      new Promise<string[]>((_resolve, reject) => {
        (token as MockCancellationToken).onCancel = () => {
          reject(new Error("Download cancelled"));
        };
      });

    const service = new AppUpdaterService({
      currentVersion: "0.1.0",
      isPackaged: true,
      execPath: "C:\\WordHub\\WordHub.exe",
      existsSync: () => true,
      getUserDataDir: () => userData,
      disableAutoCheck: true,
      emit: () => undefined,
      loadAdapter: () => adapter,
      openExternal: vi.fn(async () => undefined),
    });
    await service.init();
    await service.checkForUpdates();

    const downloadPromise = service.downloadUpdate();
    expect(service.getState().status).toBe("downloading");
    const cancelledState = service.cancelDownload();
    expect(cancelledState.status).toBe("available");
    expect(adapter.lastToken?.cancelled).toBe(true);

    const finished = await downloadPromise;
    expect(finished.status).toBe("available");
    expect(finished.error).toBeUndefined();
    service.dispose();
  });

  it("allows checkForUpdates in portable mode but blocks in-app download", async () => {
    const userData = await makeTempDir();
    await writeFile(
      path.join(userData, "update-prefs.json"),
      "{not-valid-json",
      "utf8",
    );
    const adapter = new MockUpdaterAdapter();
    adapter.nextCheckHandler = async (instance) => {
      instance.emit("update-available", makeUpdateInfo("0.2.0"));
    };

    const service = new AppUpdaterService({
      currentVersion: "0.1.0",
      isPackaged: true,
      execPath: "D:\\Portable\\WordHub.exe",
      existsSync: () => false,
      getUserDataDir: () => userData,
      disableAutoCheck: true,
      emit: () => undefined,
      loadAdapter: () => adapter,
      openExternal: vi.fn(async () => undefined),
    });
    await service.init();
    expect(service.getState().installMode).toBe("portable");
    expect(service.getState().canAutoUpdate).toBe(false);

    const checked = await service.checkForUpdates();
    expect(checked.status).toBe("available");
    await expect(service.downloadUpdate()).rejects.toThrow(
      /不支持应用内自动安装/,
    );
    service.dispose();
  });
});
