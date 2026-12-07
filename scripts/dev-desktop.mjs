// 启动桌面端开发模式前剥离 ELECTRON_RUN_AS_NODE。
// 部分 IDE 内置终端会注入 ELECTRON_RUN_AS_NODE=1，导致 Electron 退化为纯 Node 而报 BrowserWindow 导入错误。
import { spawnSync } from "node:child_process";
import { join } from "node:path";

const cwd = process.cwd().replace(/^[a-z]:/u, (drive) => drive.toUpperCase());
const env = { ...process.env };
delete env.ELECTRON_RUN_AS_NODE;

const entry = join(
  cwd,
  "node_modules",
  "electron-vite",
  "bin",
  "electron-vite.js",
);
const result = spawnSync(
  process.execPath,
  [
    entry,
    "dev",
    "--config",
    "apps/desktop/electron.vite.config.ts",
    ...process.argv.slice(2),
  ],
  {
    cwd,
    env,
    stdio: "inherit",
  },
);
process.exit(result.status ?? 0);
