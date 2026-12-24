// 不启动界面，直接用后台运行时跑真实模型工作流，供不能弹窗口时使用。接口与 live-project.mjs 的同名方法一致。
import { randomUUID } from "node:crypto";
import { createRunExecutor } from "../../packages/runtime/dist/index.js";
import { readEvents, WORKFLOW_ENDS } from "./live-project.mjs";
import { projectStorage } from "./seed-session.mjs";
import {
  cleanAppEnv,
  prepareChannel,
  requireTestChannel,
} from "./test-channel.mjs";
import path from "node:path";

const root = path.resolve(import.meta.dirname, "../..");
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

export async function openHeadlessProject({ folder, userData }) {
  const channel = requireTestChannel("后台验收");
  prepareChannel(userData, channel);
  // 与应用进程一样去掉其他密钥，漏配的角色直接报错，不会用到付费模型
  const kept = cleanAppEnv();
  for (const name of Object.keys(process.env))
    if (!(name in kept)) delete process.env[name];
  const waiting = new Map();
  const executor = createRunExecutor({
    storageRoot: userData,
    workspaceRoot: root,
    post: (message) => {
      if (message.type === "response") {
        waiting.get(message.requestId)?.(message);
        waiting.delete(message.requestId);
      } else if (message.type === "run.waiting_approval") {
        void invoke("run.approve", {
          runId: message.runId,
          approved: true,
        }).catch(() => undefined);
      }
    },
  });
  await executor.ready;
  await executor.handle({
    type: "credentials.sync",
    keys: { [channel.id]: channel.key },
  });

  async function invoke(type, payload) {
    const requestId = randomUUID();
    const reply = new Promise((resolve) => waiting.set(requestId, resolve));
    void executor.handle({ ...payload, type, requestId });
    const { ok, result, error } = await reply;
    if (!ok) throw new Error(error);
    return result;
  }

  const created = await invoke("project.create", {
    name: path.basename(folder),
    folderPath: folder,
  });
  const projectId = created.id ?? created.project.id;
  const storage = projectStorage(userData);
  const events = (after = 0) => readEvents(storage, after);

  return {
    projectId,
    storage,
    events,
    invoke,
    async runWorkflow(prompt, timeout = 900_000) {
      const from = events().at(-1)?.seq ?? 0;
      const runId = `run_${randomUUID()}`;
      const session = await invoke("session.create", {
        projectId,
        title: "后台验收",
      });
      void executor.handle({
        type: "run",
        runId,
        prompt,
        rawPrompt: prompt,
        mode: "live",
        projectPath: folder,
        projectId,
        sessionId: session.id ?? session.session?.id ?? session.sessionId,
      });
      const deadline = Date.now() + timeout;
      while (Date.now() < deadline) {
        const seen = events(from);
        const ended = seen.find((event) => WORKFLOW_ENDS.includes(event.type));
        if (ended) return { ended: ended.type, events: seen };
        await sleep(500);
      }
      throw new Error(`工作流超时：${prompt}`);
    },
    close: async () => executor.close(),
  };
}
