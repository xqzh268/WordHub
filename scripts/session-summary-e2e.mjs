// 会话滚动摘要的 Electron 回归：本地假服务商 + 32K 小窗口模型。
// 早期约定被整理成条目并带给下一轮 → 原话对不上的不收 → 查看出处、作废、恢复 → 整理失败保留上一版
// → 重启一致 → 重新整理后作废仍有效 → 关闭后不带入 → 新会话看不到。
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { _electron } from "playwright";
import { closeApp } from "./lib/close-app.mjs";
import { electronBinary, mainArgs } from "./lib/electron-target.mjs";
import { projectStorage, seedTurns } from "./lib/seed-session.mjs";
import { cleanAppEnv } from "./lib/test-channel.mjs";

const root = path.resolve(import.meta.dirname, "..");
const temp = fs.mkdtempSync(path.join(os.tmpdir(), "wordhub-summary-"));
const userData = path.join(temp, "appdata");
const project = path.join(temp, "长安夜");
fs.mkdirSync(project, { recursive: true });

let failed = 0;
const check = (name, ok, detail = "") => {
  if (!ok) failed += 1;
  console.log(
    `${ok ? "PASS" : "FAIL"}  ${name}${!ok && detail ? `  —  ${detail}` : ""}`,
  );
};

const RULE = "正文与对话都不使用感叹号";
const LENGTH = "每章写到五千字左右";
const FORGED = "裴照养一只黑猫";
const FAKE_REPLY = JSON.stringify({
  add: [
    {
      kind: "constraint",
      text: RULE,
      quote: "以后正文和对话都不要用感叹号",
      turn: 1,
    },
    {
      kind: "constraint",
      text: LENGTH,
      quote: "每章写到五千字左右",
      turn: 2,
    },
    // 助手提议、作者没有说过的话：核对原话时应被丢弃
    { kind: "decision", text: FORGED, quote: "让裴照养一只黑猫", turn: 3 },
  ],
  close: [],
  progress: "已写完第一章，正在改第二章。",
});

// ── 假服务商：整理请求回条目，其余回一句话 ─────────────────────
const requests = [];
let summaryMode = "ok";
const relay = http.createServer(async (request, response) => {
  let raw = "";
  request.setEncoding("utf8"); // 否则汉字跨块时会被拆成乱码
  for await (const chunk of request) raw += chunk;
  const body = raw ? JSON.parse(raw) : {};
  const text = JSON.stringify([body.system, body.messages]);
  const summary = /quote/u.test(text) && /progress/u.test(text);
  requests.push({ text, summary });
  const reply = summary
    ? summaryMode === "ok"
      ? FAKE_REPLY
      : "抱歉，无法整理。"
    : "知道了。";
  response.writeHead(200, { "content-type": "text/event-stream" });
  const send = (data) =>
    response.write(`event: ${data.type}\ndata: ${JSON.stringify(data)}\n\n`);
  send({
    type: "message_start",
    message: {
      id: "m",
      type: "message",
      role: "assistant",
      model: "small",
      content: [],
      usage: { input_tokens: 100, output_tokens: 1 },
    },
  });
  send({
    type: "content_block_start",
    index: 0,
    content_block: { type: "text", text: "" },
  });
  send({
    type: "content_block_delta",
    index: 0,
    delta: { type: "text_delta", text: reply },
  });
  send({ type: "content_block_stop", index: 0 });
  send({
    type: "message_delta",
    delta: { stop_reason: "end_turn" },
    usage: { output_tokens: 20 },
  });
  send({ type: "message_stop" });
  response.end();
});
await new Promise((resolve) => relay.listen(0, "127.0.0.1", resolve));

let app;
let page;
async function launch() {
  app = await _electron.launch({
    executablePath: electronBinary,
    args: [...mainArgs(root), `--user-data-dir=${userData}`],
    cwd: root,
    env: { ...cleanAppEnv(), WORDHUB_WORKSPACE_ROOT: root },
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
/** 发送一条消息，返回本轮发给角色（不是整理）的请求全文。 */
async function send(prompt) {
  const from = requests.length;
  const replies = await page.getByText("知道了。").count();
  await page.getByTestId("composer-input").fill(prompt);
  await page.getByTestId("send").click();
  await page.waitForFunction(
    (count) => document.body.innerText.split("知道了。").length - 1 > count,
    replies,
  );
  await page.getByTestId("stop").waitFor({ state: "detached" });
  return requests.slice(from).find((item) => !item.summary)?.text ?? "";
}
let ids;
async function settled(accept = () => true) {
  const deadline = Date.now() + 20_000;
  for (;;) {
    const state = await invoke("session.summary", ids);
    if (!state.updating && accept(state)) return state;
    if (Date.now() > deadline)
      throw new Error(`等待整理超时：${JSON.stringify(state)}`);
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
}
const chatter = (count, offset = 0) =>
  Array.from({ length: count }, (_, index) => [
    `第 ${offset + index + 1} 个小问题：这句顺不顺？`,
    "读起来通顺，不用改。".repeat(30),
  ]);

try {
  await launch();
  await invoke("settings.addProvider", {
    custom: {
      id: "small-gw",
      label: "小窗口",
      baseUrl: `http://127.0.0.1:${relay.address().port}/v1`,
      api: "anthropic-messages",
      models: [{ id: "small", contextWindow: 32_000, maxOutputTokens: 8192 }],
    },
  });
  await invoke("settings.setCredential", {
    provider: "small-gw",
    secret: "sk-fake-summary",
  });
  await app.evaluate(({ dialog }, folder) => {
    dialog.showOpenDialog = async () => ({
      canceled: false,
      filePaths: [folder],
    });
  }, project);
  await page.getByTestId("new-project").click();
  await page.getByTestId("new-project-choose-folder").click();
  await page.getByTestId("project-card").waitFor();
  for (const agentId of ["planner", "observer"])
    await invoke("settings.setAgentModel", {
      agentId,
      model: { provider: "small-gw", id: "small", reasoning: "off" },
    });

  const bar = () => page.getByTestId("session-summary");
  await send("@纲领 以后正文和对话都不要用感叹号。");
  check("内容还少时不整理、不显示摘要条", (await bar().count()) === 0);
  const { projectId } = await invoke("workspace.getSnapshot");
  const [session] = (await invoke("session.list", { projectId })).sessions;
  ids = { projectId, sessionId: session.id };
  const storage = projectStorage(userData);
  seedTurns(storage, ids, [
    ["每章写到五千字左右。", "好的。"],
    ["第一章雨景会不会太长？", "不长。另外建议让裴照养一只黑猫。"],
    ...chatter(8),
  ]);

  await send("@纲领 继续。");
  let state = await settled((item) => item.summary);
  await bar().waitFor();
  await page.getByText(/会话摘要 · 已整理 \d+ 轮 · 2 条/u).waitFor();
  check(
    "原话在作者输入里找不到的条目不收",
    state.summary.entries.length === 2 &&
      !JSON.stringify(state.summary.entries).includes(FORGED),
    JSON.stringify(state.summary.entries),
  );
  const long = `@纲领 请记住下面的长文：${"更鼓三声，坊门已闭。".repeat(400)}结尾标记。`;
  const carried = await send(long);
  check(
    "早期约定带给下一轮",
    carried.includes(RULE) && carried.includes(LENGTH),
  );
  check(
    "32K 窗口下本轮指令完整",
    carried.includes("更鼓三声，坊门已闭。".repeat(400)) &&
      carried.includes("结尾标记"),
  );
  check(
    "上下文清单列出会话摘要",
    (await page.locator(".context-panel").last().innerText()).includes(
      "含会话摘要",
    ),
  );
  await settled();

  // ── 查看与更正 ─────────────────────────────────────────
  const [rule, length] = state.summary.entries;
  await page.getByTestId("summary-toggle").click();
  await page.getByTestId(`summary-source-${rule.id}`).click();
  await page
    .locator(".summary-source", { hasText: "以后正文和对话都不要用感叹号" })
    .waitFor();
  check("可以查看出处原文", true);
  for (const theme of ["light", "dark"]) {
    await page.evaluate((value) => {
      document.documentElement.dataset.theme = value;
    }, theme);
    check(
      `摘要面板在 ${theme} 主题下不横向溢出，输入框可见`,
      (await bar().evaluate((el) => el.scrollWidth <= el.clientWidth + 1)) &&
        (await page.getByTestId("composer-input").isVisible()),
    );
    if (process.env.WORDHUB_SHOTS)
      await page.screenshot({
        path: path.join(process.env.WORDHUB_SHOTS, `summary-${theme}.png`),
      });
  }
  const entryOf = (entry, status) =>
    page.locator(
      `[data-testid="summary-entry-${entry.id}"][data-status="${status}"]`,
    );
  await page.getByTestId(`summary-dismiss-${length.id}`).click();
  await entryOf(length, "dismissed").waitFor({ state: "attached" });
  const without = await send("@纲领 继续二。");
  check(
    "作废的条目不再带入",
    without.includes(RULE) && !without.includes(LENGTH),
  );
  await page.locator(".summary-inactive > summary").click();
  await page.getByTestId(`summary-restore-${length.id}`).click();
  await entryOf(length, "active").waitFor();
  check("恢复后重新带入", (await send("@纲领 继续三。")).includes(LENGTH));
  await page.getByTestId(`summary-dismiss-${rule.id}`).click();
  await entryOf(rule, "dismissed").waitFor({ state: "attached" });

  // ── 整理失败 ───────────────────────────────────────────
  await settled();
  summaryMode = "bad";
  seedTurns(storage, ids, chatter(8, 20));
  await send("@纲领 继续四。");
  state = await settled((item) => item.error);
  await page.getByTestId("summary-toggle").getByText("上次整理失败").waitFor();
  check(
    "失败时保留上一版，下一轮照常进行并带入",
    state.summary.entries.length === 2 &&
      (await send("@纲领 继续五。")).includes(LENGTH),
  );
  summaryMode = "ok";
  await settled();

  // ── 重启、重新整理 ──────────────────────────────────────
  const before = await settled();
  await closeApp(app);
  await launch();
  await page.getByTestId("summary-toggle").waitFor();
  const reopened = await invoke("session.summary", ids);
  check(
    "重启后摘要一致",
    JSON.stringify(reopened.summary) === JSON.stringify(before.summary),
  );
  await page.getByTestId("summary-toggle").click();
  await page.getByTestId("summary-rebuild").click();
  await page.getByTestId("summary-rebuild-confirm").click();
  state = await settled(
    (item) => item.summary.updatedAt !== before.summary.updatedAt,
  );
  const activeTexts = state.summary.entries
    .filter((entry) => entry.status === "active")
    .map((entry) => entry.text);
  check(
    "从头整理后，作废的约定仍然作废，其余保留",
    !state.error && activeTexts.includes(LENGTH) && !activeTexts.includes(RULE),
    JSON.stringify(state.summary.entries),
  );

  // ── 关闭与隔离 ─────────────────────────────────────────
  await invoke("project.prefs.set", { projectId, autoSessionSummary: false });
  check("关闭后不带入", !(await send("@纲领 继续六。")).includes(LENGTH));
  await invoke("project.prefs.set", { projectId, autoSessionSummary: true });
  await page.locator('button[aria-label="新会话"]').click();
  await bar().waitFor({ state: "detached" });
  check(
    "新会话看不到其他会话的摘要",
    !(await send("@纲领 新会话的第一句。")).includes(LENGTH),
  );
} catch (error) {
  check("脚本异常", false, String(error?.stack ?? error));
} finally {
  await closeApp(app);
  relay.closeAllConnections();
  relay.close();
  await fs.promises.rm(temp, { recursive: true, force: true }).catch(() => {});
}
process.exit(failed ? 1 : 0);
