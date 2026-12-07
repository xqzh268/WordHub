export type AppInstallMode = "nsis" | "portable" | "dev";

export type AppUpdateStatus =
  | "idle"
  | "checking"
  | "available"
  | "not-available"
  | "downloading"
  | "downloaded"
  | "error";

export interface AppUpdateProgress {
  percent: number;
  transferred: number;
  total: number;
  bytesPerSecond: number;
}

export interface AppUpdateState {
  currentVersion: string;
  installMode: AppInstallMode;
  canAutoUpdate: boolean;
  allowPrerelease: boolean;
  autoCheckOnStartup: boolean;
  status: AppUpdateStatus;
  availableVersion?: string;
  releaseName?: string;
  releaseDate?: string;
  releaseNotes?: string;
  releaseUrl: string;
  progress?: AppUpdateProgress;
  checkedAt?: string;
  error?: string;
}

export interface AppUpdatePrefsPatch {
  allowPrerelease?: boolean;
  autoCheckOnStartup?: boolean;
}
