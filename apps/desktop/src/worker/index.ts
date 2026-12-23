import path from "node:path";
import { createRunExecutor, type RuntimeRequest } from "@wordhub/runtime";
import { net } from "electron";
import { createSystemFetch } from "./system-fetch.js";

type ParentPort = {
  on(
    event: "message",
    listener: (event: { data: RuntimeRequest }) => void,
  ): void;
  postMessage(message: unknown): void;
};
const port = (process as NodeJS.Process & { parentPort?: ParentPort })
  .parentPort;
if (!port) throw new Error("WordHub worker requires Electron utilityProcess");
// 模型、余额、引擎下载等请求都经全局 fetch 发出。用户显式让 Node 读代理环境变量时以环境变量为准。
if (process.env.NODE_USE_ENV_PROXY !== "1")
  globalThis.fetch = createSystemFetch(net.fetch.bind(net) as typeof fetch);
const executor = createRunExecutor({
  workspaceRoot: process.env.WORDHUB_WORKSPACE_ROOT ?? process.cwd(),
  storageRoot:
    process.env.WORDHUB_STORAGE_ROOT ??
    path.join(process.env.LOCALAPPDATA ?? process.cwd(), "WordHub"),
  post: (message) => port.postMessage(message),
});
port.on("message", ({ data }) => {
  void executor.handle(data);
});
executor.ready.then(() =>
  port.postMessage({ type: "ready", pid: process.pid }),
);
