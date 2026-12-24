// 论文质量回路的 Electron 回归：本地假服务商，不需要 LaTeX 引擎。
// 未信任时检查排版会说明原因并正常结束；局部修改的审批卡逐处显示改动，批准后只改那几处，重开后显示一致。
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { _electron } from "playwright";
import { closeApp } from "./lib/close-app.mjs";
import { electronBinary, mainArgs } from "./lib/electron-target.mjs";
import { cleanAppEnv } from "./lib/test-channel.mjs";

const root = path.resolve(import.meta.dirname, "..");
const temp = fs.mkdtempSync(path.join(os.tmpdir(), "wordhub-quality-"));
const paper = path.join(temp, "论文");
const chapter = path.join(paper, "chapters", "1-intro.tex");
fs.mkdirSync(path.dirname(chapter), { recursive: true });
fs.writeFileSync(
  path.join(paper, "main.tex"),
  "\\documentclass{article}\n\\begin{document}\n\\include{chapters/1-intro}\n\\end{document}\n",
);
const SOURCE =
  "\\chapter{绪论}\n路径 \\texttt{src/a_b.cs} 见源码。\n不该改动的一行。\n表格 \\texttt{very/long/path.cs}。\n";
fs.writeFileSync(chapter, SOURCE);

let failed = 0;
const check = (name, ok, detail = "") => {
  if (!ok) failed += 1;
  console.log(
    `${ok ? "PASS" : "FAIL"}  ${name}${!ok && detail ? `  —  ${detail}` : ""}`,
  );
};

const relay = http.createServer(async (request, response) => {
  let raw = "";
  request.setEncoding("utf8"); // 否则汉字跨块时会被拆成乱码
  for await (const chunk of request) raw += chunk;
  const text = JSON.stringify((raw ? JSON.parse(raw) : {}).messages ?? []);
  const hash = /内容哈希：(sha256:[a-f0-9]{64})/u.exec(text)?.[1];
  const block = text.includes("已修改 chapters/1-intro.tex")
    ? { text: "两处已改好。" }
    : hash
      ? {
          tool: "latex_edit",
          input: {
            path: "chapters/1-intro.tex",
            expectedHash: hash,
            edits: [
              { old: "\\texttt{src/a_b.cs}", new: "\\nolinkurl{src/a_b.cs}" },
              {
                old: "\\texttt{very/long/path.cs}",
                new: "\\nolinkurl{very/long/path.cs}",
              },
            ],
          },
        }
      : { tool: "latex_read", input: { path: "chapters/1-intro.tex" } };
  response.writeHead(200, { "content-type": "text/event-stream" });
  const send = (data) =>
    response.write(`event: ${data.type}\ndata: ${JSON.stringify(data)}\n\n`);
  send({
    type: "message_start",
    message: {
      id: "m",
      type: "message",
      role: "assistant",
      model: "m",
      content: [],
      usage: { input_tokens: 10, output_tokens: 1 },
    },
  });
  send({
    type: "content_block_start",
    index: 0,
    content_block: block.tool
      ? { type: "tool_use", id: `c${text.length}`, name: block.tool, input: {} }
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
    usage: { output_tokens: 5 },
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
  await page.waitForFunction(
    async () =>
      (await window.wordhub?.invoke("workspace.getSnapshot"))?.worker ===
      "ready",
  );
  return page;
}
const editsText = async (page) =>
  (await page.locator(".approval-edits").innerText()).replace(/\s+/gu, " ");

try {
  let page = await launch();
  const invoke = (command, payload) =>
    page.evaluate(
      ([name, body]) => window.wordhub.invoke(name, body),
      [command, payload],
    );
  await invoke("settings.addProvider", {
    custom: {
      id: "fake-gw",
      label: "假服务商",
      baseUrl: `http://127.0.0.1:${relay.address().port}/v1`,
      api: "anthropic-messages",
      models: [{ id: "m" }],
    },
  });
  await invoke("settings.setCredential", {
    provider: "fake-gw",
    secret: "sk-fake-quality",
  });
  await app.evaluate(({ dialog }, folder) => {
    dialog.showOpenDialog = async () => ({
      canceled: false,
      filePaths: [folder],
    });
  }, paper);
  await page.getByTestId("new-project").click();
  await page.getByTestId("new-project-kind").selectOption("academic");
  await page.getByTestId("new-project-choose-folder").click();
  await page.getByTestId("academic-workspace").waitFor();
  await invoke("settings.setAgentModel", {
    agentId: "editor",
    model: { provider: "fake-gw", id: "m", reasoning: "off" },
  });

  const send = async (text) => {
    await page.getByTestId("composer-input").fill(text);
    await page.getByTestId("send").click();
  };
  await send("检查排版 chapters/1-intro.tex");
  const skipped = page.locator(".notice", { hasText: "没有检查编译" });
  await skipped.waitFor();
  await page.getByTestId("stop").waitFor({ state: "detached" });
  check(
    "未信任时说明原因并正常结束，不改文件",
    (await skipped.innerText()).includes("项目尚未被信任") &&
      fs.readFileSync(chapter, "utf8") === SOURCE,
  );

  await send("@编辑 把两处路径改成可断行的写法");
  await page.locator(".approval:not(.resolved)").waitFor();
  const live = await editsText(page);
  check(
    "审批卡逐处显示改动前后",
    (await page.locator(".approval h3").innerText()).includes("共修改 2 处") &&
      ["第 1 处", "第 2 处", "改前", "改后", "\\nolinkurl{src/a_b.cs}"].every(
        (part) => live.includes(part),
      ),
    live,
  );
  for (const theme of ["light", "dark"]) {
    await page.evaluate((value) => {
      document.documentElement.dataset.theme = value;
    }, theme);
    check(
      `审批卡在 ${theme} 主题下不横向溢出`,
      await page
        .locator(".approval")
        .evaluate((el) => el.scrollWidth <= el.clientWidth + 1),
    );
    if (process.env.WORDHUB_SHOTS)
      await page.screenshot({
        path: path.join(process.env.WORDHUB_SHOTS, `edits-${theme}.png`),
      });
  }
  check("批准前文件不变", fs.readFileSync(chapter, "utf8") === SOURCE);
  await page.locator(".approval:not(.resolved) .btn-primary").click();
  await page.getByText("两处已改好。").first().waitFor();
  check(
    "批准后只改了这两处",
    fs.readFileSync(chapter, "utf8") ===
      SOURCE.replaceAll("\\texttt{", "\\nolinkurl{"),
  );

  await closeApp(app);
  page = await launch();
  await page.locator(".approval.resolved").waitFor();
  check("重开后改动与说明显示一致", (await editsText(page)) === live);
  check(
    "重开后仍有跳过编译的说明",
    (await page.locator(".notice", { hasText: "没有检查编译" }).count()) === 1,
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
