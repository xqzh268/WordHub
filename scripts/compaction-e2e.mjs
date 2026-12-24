// 运行内压缩的 Electron 回归：本地假服务商 + 小窗口模型。
// 反复读设定直到触发压缩 → 只带最初指令与要点继续 → 等待审批时强杀 → 重开批准 → 正常收尾；说明可展开，重启后仍在。
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { _electron } from "playwright";
import { closeApp } from "./lib/close-app.mjs";
import { electronBinary, mainArgs } from "./lib/electron-target.mjs";
import { cleanAppEnv } from "./lib/test-channel.mjs";

const root = path.resolve(import.meta.dirname, "..");
const temp = fs.mkdtempSync(path.join(os.tmpdir(), "wordhub-compaction-"));
const project = path.join(temp, "长安夜");
const bible = path.join(project, ".wordhub", "bible");
fs.mkdirSync(bible, { recursive: true });
fs.writeFileSync(path.join(bible, "setting.md"), "坊门夜闭。".repeat(700));
const NOTES = "已核对 setting.md：坊门夜闭。下一步写 ledger.md。";
const PROMPT = "@纲领 通读设定后写出台账。";

let failed = 0;
const check = (name, ok, detail = "") => {
  if (!ok) failed += 1;
  console.log(
    `${ok ? "PASS" : "FAIL"}  ${name}${!ok && detail ? `  —  ${detail}` : ""}`,
  );
};

// ── 假服务商：按收到的对话决定下一步 ─────────────────────────
const requests = [];
const relay = http.createServer(async (request, response) => {
  let raw = "";
  request.setEncoding("utf8"); // 否则汉字跨块时会被拆成乱码
  for await (const chunk of request) raw += chunk;
  const { messages = [] } = raw ? JSON.parse(raw) : {};
  const text = JSON.stringify(messages);
  const summary = text.includes("请把到目前为止的工作");
  const handedOff = text.includes("【文枢交接要点】");
  const wrote = text.includes("作者已批准");
  requests.push({ text, summary, handedOff, wrote });
  const block = summary
    ? { text: NOTES }
    : wrote
      ? { text: "台账已写好。" }
      : handedOff
        ? {
            tool: "bible_propose",
            input: { path: "ledger.md", content: "# 台账\n- 坊门夜闭\n" },
          }
        : { tool: "bible_read", input: { path: "setting.md" } };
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
      usage: { input_tokens: Math.ceil(text.length / 2), output_tokens: 1 },
    },
  });
  send({
    type: "content_block_start",
    index: 0,
    content_block: block.tool
      ? {
          type: "tool_use",
          id: `call_${requests.length}`,
          name: block.tool,
          input: {},
        }
      : { type: "text", text: "" },
  });
  send({
    type: "content_block_delta",
    index: 0,
    delta: block.tool
      ? { type: "input_json_delta", partial_json: JSON.stringify(block.input) }
      : { type: "text_delta", text: block.text },
  });
  send({ type: "content_block_stop", index: 0 });
  send({
    type: "message_delta",
    delta: { stop_reason: block.tool ? "tool_use" : "end_turn" },
    usage: { output_tokens: 20 },
  });
  send({ type: "message_stop" });
  response.end();
});
await new Promise((resolve) => relay.listen(0, "127.0.0.1", resolve));

let app;
async function launch() {
  app = await _electron.launch({
    executablePath: electronBinary,
    args: [...mainArgs(root), `--user-data-dir=${path.join(temp, "appdata")}`],
    cwd: root,
    env: { ...cleanAppEnv(), WORDHUB_WORKSPACE_ROOT: root },
  });
  const page = await app.firstWindow();
  page.setDefaultTimeout(20_000);
  await page.getByTestId("worker-status").waitFor({ timeout: 30_000 });
  await page.waitForFunction(
    async () =>
      (await window.wordhub.invoke("workspace.getSnapshot")).worker === "ready",
  );
  return page;
}

try {
  let page = await launch();
  const invoke = (command, payload) =>
    page.evaluate(
      ([name, body]) => window.wordhub.invoke(name, body),
      [command, payload],
    );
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
    secret: "sk-fake-compaction",
  });
  await app.evaluate(({ dialog }, folder) => {
    dialog.showOpenDialog = async () => ({
      canceled: false,
      filePaths: [folder],
    });
  }, project);
  await page.getByTestId("new-project").click();
  await page.getByTestId("new-project-choose-folder").click();
  await page.waitForFunction(
    async () =>
      (await window.wordhub.invoke("workspace.getSnapshot")).projectId,
  );
  await invoke("settings.setAgentModel", {
    agentId: "planner",
    model: { provider: "small-gw", id: "small", reasoning: "off" },
  });

  await page.getByTestId("composer-input").fill(PROMPT);
  await page.getByTestId("send").click();
  const pending = page.locator(".approval:not(.resolved)");
  await pending.waitFor();
  const notice = page.locator(".notice-more").first();
  check("聊天里说明已压缩", (await notice.innerText()).includes("整理成要点"));
  const after = requests.find((item) => item.handedOff && !item.summary);
  check(
    "压缩后只带最初指令与要点，不带旧的工具结果",
    after.text.includes("通读设定后写出台账") &&
      after.text.includes(NOTES) &&
      !after.text.includes("tool_result") &&
      !after.text.includes("tool_use"),
  );
  await notice.locator("summary").click();
  check(
    "要点可展开查看",
    (await notice.locator(".notice-detail").innerText()).includes(NOTES),
  );
  for (const theme of ["light", "dark"]) {
    await page.evaluate((value) => {
      document.documentElement.dataset.theme = value;
    }, theme);
    check(
      `说明在 ${theme} 主题下不横向溢出`,
      await notice.evaluate((el) => el.scrollWidth <= el.clientWidth + 1),
    );
    if (process.env.WORDHUB_SHOTS)
      await page.screenshot({
        path: path.join(process.env.WORDHUB_SHOTS, `compaction-${theme}.png`),
      });
  }

  // 密钥由系统加密，主密钥存在 Local State 里，Chromium 首次启动后过几秒才写盘；太早强杀会读不出密钥
  const localState = path.join(temp, "appdata", "Local State");
  const keyDeadline = Date.now() + 40_000;
  const keySaved = () =>
    fs.existsSync(localState) &&
    fs.readFileSync(localState, "utf8").includes("encrypted_key");
  const waitedFrom = Date.now();
  while (!keySaved() && Date.now() < keyDeadline)
    await new Promise((resolve) => setTimeout(resolve, 200));
  if (process.env.WORDHUB_SHOTS)
    console.log(`主密钥落盘等待 ${Date.now() - waitedFrom} ms`);

  const summaries = () => requests.filter((item) => item.summary).length;
  const before = summaries();
  spawnSync("taskkill", ["/PID", String(app.process().pid), "/T", "/F"], {
    stdio: "ignore",
  });
  await new Promise((resolve) => setTimeout(resolve, 1500));
  page = await launch();
  await page.locator(".approval:not(.resolved)").waitFor();
  check(
    "强杀重开后压缩说明与审批都在",
    (await page.locator(".notice-more").count()) === before,
  );
  await page.locator(".approval:not(.resolved) .btn-primary").click();
  await page.getByText("台账已写好。").first().waitFor();
  check(
    "批准后写入并正常收尾",
    fs.readFileSync(path.join(bible, "ledger.md"), "utf8").includes("坊门夜闭"),
  );
  const last = requests.at(-1);
  check(
    "恢复后从压缩后的状态继续，没有重新压缩",
    last.handedOff && last.wrote && summaries() === before,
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
