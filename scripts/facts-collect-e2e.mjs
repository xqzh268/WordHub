// 整本书一次整理与批量确认的端到端检查（真实 Electron，mock 后台，不调用模型）。
// 只通过 window.wordhub.invoke 调用命令，不依赖界面元素。
// 用法：npm run build:desktop && node scripts/facts-collect-e2e.mjs
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { _electron } from "playwright";
import { closeApp } from "./lib/close-app.mjs";
import { electronBinary, mainArgs } from "./lib/electron-target.mjs";
import { cleanAppEnv } from "./lib/test-channel.mjs";

const root = path.resolve(import.meta.dirname, "..");
const temp = fs.mkdtempSync(path.join(os.tmpdir(), "wordhub-facts-collect-"));
const userData = path.join(temp, "appdata");
const folder = path.join(temp, "长安夜");
const chapters = ["第一章", "第二章", "第三章"].map(
  (name) => `chapters/${name}.md`,
);
const write = (index, text) =>
  fs.writeFileSync(path.join(folder, chapters[index]), text, "utf8");
fs.mkdirSync(path.join(folder, "chapters"), { recursive: true });
write(0, "# 第一章\n\n暮鼓响过三遍。沈砚牵马进了城门。\n");
write(1, "# 第二章\n\n渡口起了大雾。苏晚把铜鱼符收进袖中。\n");
write(2, "# 第三章\n\n质库的灯灭了。沈砚在后墙下等到天亮。\n");

let failed = 0;
const check = (name, ok, detail) => {
  if (!ok) failed += 1;
  console.log(
    `${ok ? "PASS" : "FAIL"}  ${name}${ok ? "" : `  —  ${JSON.stringify(detail)?.slice(0, 400)}`}`,
  );
};
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

let app;
let page;
let projectId;
async function launch() {
  app = await _electron.launch({
    executablePath: electronBinary,
    args: [...mainArgs(root), `--user-data-dir=${userData}`],
    cwd: root,
    env: {
      ...cleanAppEnv(),
      WORDHUB_MOCK: "1",
      // 每章约一两秒，留出时间观察进度与停止
      WORDHUB_MOCK_TOKEN_RATE: "80",
      WORDHUB_WORKSPACE_ROOT: root,
    },
  });
  page = await app.firstWindow();
  await page.waitForFunction(
    async () =>
      (await window.wordhub?.invoke("workspace.getSnapshot"))?.worker ===
      "ready",
    null,
    { timeout: 20_000 },
  );
  // 收集推送的进度
  await page.evaluate(() => {
    window.collectionLog = [];
    window.wordhub.subscribe((event) => {
      if (
        event.type === "run.event" &&
        event.payload.type === "facts.collection"
      )
        window.collectionLog.push(event.payload.collection);
    });
  });
}
const invoke = (command, payload) =>
  page.evaluate(
    ([name, input]) => window.wordhub.invoke(name, input),
    [command, payload],
  );
const collection = () => invoke("facts.collection", { projectId });
const facts = async () => (await invoke("fact.list", { projectId })).facts;
const log = () => page.evaluate(() => window.collectionLog);
async function until(read, accept, timeout = 30_000) {
  const deadline = Date.now() + timeout;
  let value = await read();
  while (!accept(value) && Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 100));
    value = await read();
  }
  return value;
}
const idle = () => until(collection, (state) => !state.running);
const rejects = (command, payload) =>
  invoke(command, payload).then(
    () => false,
    () => true,
  );

try {
  await launch();
  await app.evaluate(({ dialog }, chosen) => {
    dialog.showOpenDialog = async () => ({
      canceled: false,
      filePaths: [chosen],
    });
  }, folder);
  const opened = await invoke("workspace.chooseFolder", {});
  projectId = opened.projectId;
  const sessionId = opened.sessionId;
  const chat = () => invoke("chat.list", { projectId, sessionId });
  const chatBefore = await chat();

  let state = await collection();
  check("三章都待整理", same(state, { pending: chapters }), state);

  // 第一章写完后停止，再继续
  state = await invoke("facts.collect", { projectId });
  check(
    "开始后立即返回进度",
    same(state.running, { chapter: chapters[0], done: 0, total: 3 }),
    state,
  );
  state = await until(collection, (item) => item.running?.done === 1);
  check(
    "第一章写完后进到第二章",
    state.running?.chapter === chapters[1] && state.pending.length === 2,
    state,
  );
  const first = await facts();
  check(
    "第一章的事实已经出现，都是待确认",
    first.length === 4 &&
      first.every(
        (fact) => fact.chapter === chapters[0] && fact.status === "proposed",
      ),
    first,
  );
  check(
    "两个人物、一条关系、一个事件",
    same(first.map(({ kind }) => kind).sort(), [
      "character_state",
      "character_state",
      "event",
      "relation",
    ]),
    first,
  );
  state = await invoke("facts.collect.stop", { projectId });
  check(
    "停止后保留已完成的章",
    same(state, { pending: chapters.slice(1) }),
    state,
  );
  await new Promise((resolve) => setTimeout(resolve, 3000));
  check("停止后不再写入", (await facts()).length === 4, await facts());

  state = await invoke("facts.collect", { projectId });
  check(
    "继续时只剩两章",
    state.running?.chapter === chapters[1] && state.running?.total === 2,
    state,
  );
  state = await idle();
  check("全书整理完", same(state, { pending: [] }), state);
  check("三章共 12 条事实", (await facts()).length === 12, await facts());
  const pushed = await log();
  check(
    "进度逐章推送，最后一次不再进行",
    same(
      pushed.flatMap(({ running }) => (running ? [running.chapter] : [])),
      [chapters[0], chapters[1], chapters[1], chapters[2]],
    ) && !pushed.at(-1).running,
    pushed,
  );
  check("聊天不受影响", same(await chat(), chatBefore), await chat());

  // 批量确认
  const all = await facts();
  const ids = all
    .filter(({ chapter }) => chapter !== chapters[1])
    .map(({ id }) => id);
  check(
    "有一条不存在时整批都不写",
    (await rejects("fact.decide", {
      projectId,
      factIds: [...ids, "ghost"],
      decision: "confirm",
    })) && (await facts()).every(({ status }) => status === "proposed"),
  );
  await invoke("fact.decide", { projectId, factIds: ids, decision: "confirm" });
  check(
    "一次确认八条",
    (await facts()).filter(({ status }) => status === "confirmed").length === 8,
    await facts(),
  );

  // 改动第二章：只重新整理这一章
  write(1, "# 第二章\n\n渡口起了大雾。苏晚独自上了船。\n");
  state = await collection();
  check(
    "改动后只有这一章待整理",
    same(state, { pending: [chapters[1]] }),
    state,
  );
  state = await invoke("facts.collect", { projectId });
  check("只整理一章", state.running?.total === 1, state);
  await idle();
  const after = await facts();
  const second = after.filter(({ chapter }) => chapter === chapters[1]);
  check(
    "引文已消失的待确认事实自动驳回，仍在的保留，新的补上",
    second.filter(
      ({ quote, status }) => status === "rejected" && quote.includes("铜鱼符"),
    ).length === 2 &&
      second.filter(({ status }) => status === "proposed").length === 4,
    second,
  );
  check(
    "其他章已确认的不动",
    after.filter(({ status }) => status === "confirmed").length === 8,
    after,
  );

  await closeApp(app);
  await launch();
  check("重启后事实一致", same(await facts(), after), await facts());
  state = await collection();
  check("重启后没有待整理的章", same(state, { pending: [] }), state);
} catch (error) {
  check("脚本未异常", false, String(error?.stack ?? error));
} finally {
  await closeApp(app);
  await fs.promises
    .rm(temp, { recursive: true, force: true, maxRetries: 5, retryDelay: 400 })
    .catch(() => undefined);
}
console.log(failed ? `\n${failed} 项未通过` : "\n全部通过");
process.exit(failed ? 1 : 0);
