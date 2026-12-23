// npm run build:desktop && node scripts/m8-continuity-e2e.mjs
// 使用独立用户目录、临时小说项目与模拟后台，检查真实窗口中的连续对话。
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { _electron } from "playwright";
import { closeApp } from "./lib/close-app.mjs";
import { electronBinary, mainArgs } from "./lib/electron-target.mjs";

const root = fileURLToPath(new URL("../", import.meta.url));
const temp = mkdtempSync(path.join(tmpdir(), "wordhub-m80-"));
const folder = path.join(temp, "对话接续");
mkdirSync(folder);
const { ELECTRON_RUN_AS_NODE, DEEPSEEK_API_KEY, ...env } = process.env;
const errors = [];
let app;
let page;
async function launch() {
  app = await _electron.launch({
    executablePath: electronBinary,
    args: [...mainArgs(root), `--user-data-dir=${path.join(temp, "data")}`],
    cwd: root,
    env: { ...env, WORDHUB_MOCK: "1", WORDHUB_WORKSPACE_ROOT: root },
  });
  page = await app.firstWindow();
  page.setDefaultTimeout(15000);
  page.on("pageerror", (error) => errors.push(error.message));
  await page.getByTestId("worker-status").filter({ hasText: "待命" }).waitFor();
}

const panels = () => page.locator(".context-panel");
async function send(prompt, expectedCount) {
  await page.getByTestId("composer-input").fill(prompt);
  await page.getByTestId("send").click();
  await panels()
    .nth(expectedCount - 1)
    .waitFor();
  await page.getByTestId("stop").waitFor({ state: "detached" });
  assert.equal(await panels().count(), expectedCount);
  const panel = panels().last();
  await panel.locator("summary").click();
  await panel.locator(".context-list").waitFor();
  const text = await panel.innerText();
  assert.match(text, /本轮指令/);
  assert.match(text, /约 [\d,]+ token/);
  assert.equal(
    await panel.evaluate((el) => el.scrollWidth <= el.clientWidth + 1),
    true,
  );
  return text;
}

try {
  await launch();
  await app.evaluate(({ dialog }, folderPath) => {
    dialog.showOpenDialog = async () => ({
      canceled: false,
      filePaths: [folderPath],
    });
  }, folder);
  await page.getByTestId("new-project").click();
  await page.getByTestId("new-project-choose-folder").click();
  await page.getByTestId("project-card").waitFor();
  const first = await send("@评审 请记住书名为落照。", 1);
  assert.doesNotMatch(first, /沿用 [1-9]/);
  const second = await send("@编辑 继续，沿用刚才的书名。", 2);
  assert.match(second, /沿用 1 轮/);
  await panels()
    .last()
    .screenshot({ path: path.join(temp, "context.png") });
  console.log("PASS 跨角色沿用一轮，清单可展开", temp);

  await page.locator('button[aria-label="新会话"]').click();
  await page.locator(".session-row").nth(1).waitFor();
  await panels().first().waitFor({ state: "detached" });
  assert.doesNotMatch(await send("@评审 另起一个题目。", 1), /沿用 [1-9]/);
  console.log("PASS 新会话隔离");

  await closeApp(app);
  await launch();
  await page.locator(".session-row").nth(1).waitFor();
  await page.locator(".session-row:not(.active)").first().click();
  await panels().first().waitFor();
  if ((await panels().count()) === 1) {
    await page.locator(".session-row:not(.active)").first().click();
  }
  await panels().nth(1).waitFor();
  await panels().nth(1).locator("summary").click();
  assert.equal(await panels().nth(1).innerText(), second);
  assert.match(await send("@评审 再检查一次。", 3), /沿用 2 轮/);
  console.log("PASS 重启后切换历史会话，清单一致，第三次发送沿用两轮");
  for (let n = 4; n <= 7; n++) await send(`@评审 第 ${n} 次讨论。`, n);
  const eighth = await send("@评审 继续检查。", 8);
  assert.match(eighth, /沿用 6 轮/);
  assert.match(eighth, /1 轮未带入/);
  await panels()
    .last()
    .screenshot({ path: path.join(temp, "limited.png") });
  console.log("PASS 仅保留最近六轮并提示省略数量");

  // 模拟模型的窗口是 128K，首次输入上限约 12,800 token（按每 2 字 1 token 估算）
  await page.getByTestId("composer-input").fill("@评审 " + "长".repeat(26000));
  await page.getByTestId("send").click();
  await page.locator(".msg-error").filter({ hasText: "预算" }).waitFor();
  await page.getByTestId("stop").waitFor({ state: "detached" });
  assert.equal(await panels().count(), 8);
  assert.match(await send("@评审 缩短后重试。", 9), /2 轮未带入/);
  console.log("PASS 超限可见，失败轮次未计入下次历史");

  await send(`@评审 ${"长".repeat(14000)}`, 10);
  const excerpted = await send("@评审 接着上一条说。", 11);
  assert.match(excerpted, /沿用 1 轮/);
  assert.match(excerpted, /上一轮已节选/);
  await panels()
    .last()
    .screenshot({ path: path.join(temp, "excerpted.png") });
  console.log("PASS 上一轮过长时节选带入并在清单中说明");
  assert.deepEqual(errors, []);
} catch (error) {
  if (page && !page.isClosed()) {
    await page.screenshot({ path: path.join(temp, "failure.png") });
    console.error(
      temp,
      errors,
      (await page.locator(".chat").innerText()).slice(-600),
    );
  }
  throw error;
} finally {
  await closeApp(app);
}
