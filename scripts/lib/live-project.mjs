// 真实模型验收共用：启动应用、新建小说项目、逐题提问、跑工作流。渠道偶尔没有账号或挂起，按“未答”重问。
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { _electron } from "playwright";
import { closeApp } from "./close-app.mjs";
import { electronBinary, mainArgs } from "./electron-target.mjs";
import { projectStorage } from "./seed-session.mjs";
import { cleanAppEnv, prepareChannel, redact } from "./test-channel.mjs";

const root = path.resolve(import.meta.dirname, "../..");
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
export const WORKFLOW_ENDS = [
  "workflow.finished",
  "workflow.failed",
  "workflow.cancelled",
];

/** 读项目事件库里 seq 大于 after 的事件。 */
export function readEvents(storage, after) {
  const db = new DatabaseSync(path.join(storage, "wordhub.sqlite"), {
    readOnly: true,
  });
  try {
    return db
      .prepare("SELECT * FROM events WHERE seq > ? ORDER BY seq")
      .all(after)
      .map((row) => ({ ...row, payload: JSON.parse(row.payload_json) }));
  } finally {
    db.close();
  }
}

export async function openLiveProject({ folder, userData }) {
  const channelEnv = prepareChannel(userData);
  const { WORDHUB_MOCK, ...env } = cleanAppEnv();
  let app;
  let page;
  async function launch() {
    app = await _electron.launch({
      executablePath: electronBinary,
      args: [...mainArgs(root), `--user-data-dir=${userData}`],
      cwd: root,
      env: { ...env, ...channelEnv, WORDHUB_WORKSPACE_ROOT: root },
    });
    page = await app.firstWindow();
    page.setDefaultTimeout(20_000);
    await page.waitForFunction(
      async () =>
        (await window.wordhub?.invoke("workspace.getSnapshot"))?.worker ===
        "ready",
    );
  }
  const invoke = (command, payload) =>
    page.evaluate(
      ([name, body]) => window.wordhub.invoke(name, body),
      [command, payload],
    );

  await launch();
  await app.evaluate(({ dialog }, chosen) => {
    dialog.showOpenDialog = async () => ({
      canceled: false,
      filePaths: [chosen],
    });
  }, folder);
  await page.getByTestId("new-project").click();
  await page.getByTestId("new-project-choose-folder").click();
  await page.getByTestId("project-card").waitFor();
  const { projectId } = await invoke("workspace.getSnapshot");
  const storage = projectStorage(userData);

  const events = (after = 0) => readEvents(storage, after);
  const newSession = () => page.locator('button[aria-label="新会话"]').click();

  async function submit(prompt) {
    const from = events().at(-1)?.seq ?? 0;
    await page.getByTestId("composer-input").fill(prompt);
    await page.getByTestId("send").click();
    return from;
  }
  async function askOnce(prompt) {
    await newSession();
    const from = await submit(prompt);
    const deadline = Date.now() + 90_000;
    let done;
    while (!done && Date.now() < deadline) {
      await sleep(300);
      done = events(from).find((event) =>
        ["run.finished", "run.error"].includes(event.type),
      );
    }
    if (!done)
      await page
        .getByTestId("stop")
        .click()
        .catch(() => undefined);
    await page.getByTestId("stop").waitFor({ state: "hidden" });
    const slice = events(from);
    return {
      failed: done?.type !== "run.finished",
      text: redact(
        String(done?.payload.text ?? done?.payload.error ?? "等待答复超时"),
      ),
      tools: slice
        .filter((event) => event.type === "run.tool_started")
        .map(
          ({ payload }) =>
            `${payload.tool}(${payload.args?.query ?? payload.args?.path ?? ""})`,
        ),
      manifest:
        slice.find((event) => event.type === "context.injected")?.payload
          .manifest ?? [],
    };
  }

  return {
    projectId,
    /** 当前窗口；restart 之后会换。 */
    page: () => page,
    storage,
    events,
    invoke,
    newSession,
    /** 每次都在新会话里提问，避免上一题的答复变成提示。 */
    async ask(prompt) {
      let answer = await askOnce(prompt);
      for (let retry = 0; answer.failed && retry < 4; retry += 1) {
        await sleep(20_000);
        answer = await askOnce(prompt);
      }
      return answer;
    },
    /** 在新会话里跑一个工作流，自动批准写入，返回期间的事件。 */
    async runWorkflow(prompt, timeout = 900_000) {
      await newSession();
      const from = await submit(prompt);
      const deadline = Date.now() + timeout;
      while (Date.now() < deadline) {
        const approve = page
          .locator(".approval:not(.resolved) .btn-primary:visible")
          .first();
        if (await approve.isVisible())
          await approve.click({ timeout: 3000 }).catch(() => undefined);
        const ended = events(from).find((event) =>
          WORKFLOW_ENDS.includes(event.type),
        );
        if (ended) {
          await page.getByTestId("stop").waitFor({ state: "hidden" });
          return { ended: ended.type, events: events(from) };
        }
        await sleep(500);
      }
      throw new Error(`工作流超时：${prompt}`);
    },
    async restart() {
      await closeApp(app);
      await launch();
    },
    close: () => closeApp(app),
  };
}
