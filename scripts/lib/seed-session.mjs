// 往应用正在使用的项目事件库里补入已完成的问答。存储层每次都从库里读，应用空闲时写入即可，不需要重启。
import fs from "node:fs";
import path from "node:path";
import { WordHubStore } from "../../packages/store/dist/index.js";

/** 用户数据目录里唯一一个项目的存储目录。 */
export function projectStorage(userData) {
  const dir = path.join(userData, "projects");
  const name = fs
    .readdirSync(dir)
    .find((item) => fs.existsSync(path.join(dir, item, "wordhub.sqlite")));
  if (!name) throw new Error("没有找到项目事件库");
  return path.join(dir, name);
}

/** turns 是 [作者, 助手] 的数组；ids 为 { projectId, sessionId }。会话不存在时按 title 新建。 */
export function seedTurns(storageDir, ids, turns, title) {
  const store = new WordHubStore(storageDir);
  try {
    if (title)
      store.createSession({
        projectId: ids.projectId,
        id: ids.sessionId,
        title,
      });
    for (const [user, assistant] of turns) {
      const run = store.startRun({ ...ids, prompt: user });
      const base = {
        ...ids,
        runId: run.id,
        occurredAt: new Date().toISOString(),
        visibility: "room",
      };
      store.appendEvent({
        ...base,
        type: "chat.user_message",
        actor: { type: "user", id: "user" },
        payload: { text: user },
      });
      store.appendEvent({
        ...base,
        type: "run.finished",
        actor: { type: "agent", id: "planner" },
        payload: { text: assistant, ok: true },
      });
      store.finishRun(run.id, "completed");
    }
  } finally {
    store.close();
  }
}
