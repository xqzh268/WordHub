// 从 CC Switch 导入服务商的 Electron 端到端验收：
// 造一个假的 cc-switch.db 和本地中转站，覆盖扫描、跳过原因、拉取模型、导入、密钥加密保存、分配给角色、
// 再次导入为更新、协议检测、余额、单模型测试，并确认界面、IPC 返回与主进程日志里都没有明文密钥。
// 全程使用假密钥，不读取真实的 ~/.cc-switch。
import fs from "node:fs";
import http from "node:http";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { _electron } from "playwright";
import { closeApp } from "./lib/close-app.mjs";
import { openAdvanced } from "./lib/open-advanced.mjs";

const root = path.resolve(import.meta.dirname, "..");
const electronBinary = createRequire(import.meta.url)("electron");
const tmp = (name) =>
  fs.mkdtempSync(path.join(os.tmpdir(), `wordhub-ccs-${name}-`));
const userData = tmp("ud");
const ccsDir = tmp("db");
const shots = tmp("shots");

const KEY_CLAUDE = "sk-fake-claude-000000-AAAA";
const KEY_CLAUDE_NEW = "sk-fake-claude-rotated-BBBB";
const KEY_CODEX = "sk-fake-codex-000000-CCCC";
const KEY_ECHO = "sk-fake-echo-000000-DDDD";
const OAUTH = "fake-oauth-token-must-not-leak";
const SECRETS = [KEY_CLAUDE, KEY_CLAUDE_NEW, KEY_CODEX, KEY_ECHO, OAUTH];
const leaked = (text) => SECRETS.filter((secret) => text.includes(secret));

let total = 0;
const problems = [];
const check = (name, ok, detail) => {
  total += 1;
  if (!ok) problems.push(detail === undefined ? name : `${name}: ${detail}`);
};

// ── 本地中转站 ──────────────────────────────────────────────
const REMOTE_MODELS = [
  "claude-relay-main",
  "claude-relay-fast",
  "gpt-relay-main",
  ...Array.from({ length: 9 }, (_, i) => `filler-${i}`),
];
const hits = [];
const relay = http.createServer(async (req, res) => {
  let raw = "";
  req.setEncoding("utf8"); // 否则汉字跨块时会被拆成乱码
  for await (const chunk of req) raw += chunk;
  const key =
    req.headers["x-api-key"] ??
    (req.headers.authorization ?? "").replace(/^Bearer /u, "");
  hits.push({ url: req.url, key });
  const url = new URL(req.url, "http://relay");
  const json = (status, body) => {
    res.writeHead(status, { "content-type": "application/json" });
    res.end(JSON.stringify(body));
  };
  if (url.pathname.startsWith("/echo"))
    return json(401, { error: { message: `invalid key ${key}` } });
  if (url.pathname === "/v1/models")
    return json(200, { data: REMOTE_MODELS.map((id) => ({ id })) });
  if (url.pathname === "/v1/usage")
    return json(200, { remaining: 12.5, unit: "USD", planName: "测试套餐" });
  if (req.method !== "POST") return json(404, { error: "not found" });
  const body = raw ? JSON.parse(raw) : {};
  const { model } = body;
  if (model === "claude-relay-fast")
    return json(400, { error: { message: "该模型暂不可用" } });
  const events = (list) => {
    res.writeHead(200, { "content-type": "text/event-stream" });
    for (const [event, data] of list)
      res.write(
        `${event ? `event: ${event}\n` : ""}data: ${typeof data === "string" ? data : JSON.stringify(data)}\n\n`,
      );
    res.end();
  };
  if (url.pathname === "/v1/messages") {
    const message = {
      id: "msg_1",
      type: "message",
      role: "assistant",
      model,
      content: [],
      stop_reason: null,
      stop_sequence: null,
      usage: { input_tokens: 1, output_tokens: 1 },
    };
    if (!body.stream)
      return json(200, {
        ...message,
        content: [{ type: "text", text: "ok" }],
        stop_reason: "end_turn",
      });
    return events(
      [
        { type: "message_start", message },
        {
          type: "content_block_start",
          index: 0,
          content_block: { type: "text", text: "" },
        },
        {
          type: "content_block_delta",
          index: 0,
          delta: { type: "text_delta", text: "连接成功" },
        },
        { type: "content_block_stop", index: 0 },
        {
          type: "message_delta",
          delta: { stop_reason: "end_turn", stop_sequence: null },
          usage: { output_tokens: 1 },
        },
        { type: "message_stop" },
      ].map((data) => [data.type, data]),
    );
  }
  if (url.pathname === "/v1/chat/completions") {
    const base = { id: "c1", created: 1, model };
    if (!body.stream)
      return json(200, {
        ...base,
        object: "chat.completion",
        choices: [
          {
            index: 0,
            message: { role: "assistant", content: "ok" },
            finish_reason: "stop",
          },
        ],
      });
    const chunk = (delta, finish_reason) => ({
      ...base,
      object: "chat.completion.chunk",
      choices: [{ index: 0, delta, finish_reason }],
    });
    return events([
      ["", chunk({ role: "assistant", content: "连接成功" }, null)],
      ["", chunk({}, "stop")],
      ["", "[DONE]"],
    ]);
  }
  if (url.pathname === "/v1/responses")
    return json(200, {
      id: "r1",
      object: "response",
      status: "completed",
      model,
      output: [
        {
          type: "message",
          role: "assistant",
          content: [{ type: "output_text", text: "ok" }],
        },
      ],
    });
  return json(404, { error: { message: "not found" } });
});
await new Promise((resolve) => relay.listen(0, "127.0.0.1", resolve));
const origin = `http://127.0.0.1:${relay.address().port}`;

// ── 假的 CC Switch 数据库 ───────────────────────────────────
const dbFile = path.join(ccsDir, "cc-switch.db");
const claudeConfig = (token, base = `${origin}/v1/`) =>
  JSON.stringify({
    env: {
      ANTHROPIC_BASE_URL: base,
      ANTHROPIC_AUTH_TOKEN: token,
      ANTHROPIC_MODEL: "claude-relay-main",
    },
  });
{
  const db = new DatabaseSync(dbFile);
  // 与真实环境一样用 WAL：只读扫描也不能在目录里留下 -wal/-shm。
  db.exec(
    "PRAGMA journal_mode=WAL; CREATE TABLE providers (id TEXT, app_type TEXT, name TEXT, settings_config TEXT, category TEXT, meta TEXT, is_current BOOLEAN, PRIMARY KEY (id, app_type))",
  );
  const insert = db.prepare("INSERT INTO providers VALUES (?,?,?,?,?,?,?)");
  const usageScript = JSON.stringify({
    usage_script: { enabled: true, code: "throw new Error('不应执行')" },
  });
  insert.run(
    "c1",
    "claude",
    "Relay One",
    claudeConfig(KEY_CLAUDE),
    "third_party",
    usageScript,
    1,
  );
  insert.run(
    "x1",
    "codex",
    "本地中转",
    JSON.stringify({
      auth: { OPENAI_API_KEY: KEY_CODEX },
      config: `model_provider = "relay"\n[model_providers.relay]\nbase_url = "${origin}/v1"\nwire_api = "chat"\n`,
    }),
    null,
    "{}",
    0,
  );
  insert.run(
    "echo",
    "claude",
    "Echo Relay",
    claudeConfig(KEY_ECHO, `${origin}/echo`),
    null,
    "{}",
    0,
  );
  insert.run(
    "plain",
    "claude-desktop",
    "明文地址",
    claudeConfig(KEY_ECHO, "http://relay.example.test"),
    null,
    "{}",
    0,
  );
  insert.run("g1", "gemini", "Gemini", "{}", null, "{}", 0);
  insert.run(
    "o1",
    "codex",
    "OpenAI 官方",
    JSON.stringify({
      auth: { auth_mode: "chatgpt", tokens: { access_token: OAUTH } },
      config: "",
    }),
    "official",
    "{}",
    0,
  );
  insert.run("b1", "claude", "坏数据", `{"env":"${KEY_ECHO}`, null, "{}", 0);
  db.close();
}

const env = {
  ...process.env,
  WORDHUB_MOCK: "1",
  WORDHUB_WORKSPACE_ROOT: root,
  WORDHUB_CC_SWITCH_DIR: ccsDir,
};
delete env.ELECTRON_RUN_AS_NODE;
delete env.DEEPSEEK_API_KEY;
delete env.OPENAI_API_KEY;

const app = await _electron.launch({
  executablePath: electronBinary,
  args: [
    "--lang=zh-CN",
    path.join(root, "out/main/index.js"),
    `--user-data-dir=${userData}`,
  ],
  cwd: root,
  env,
});
let mainLog = "";
app.process().stdout?.on("data", (chunk) => (mainLog += String(chunk)));
app.process().stderr?.on("data", (chunk) => (mainLog += String(chunk)));

/** 界面上出现过的内容：文本与所有输入框的值。 */
let seenUi = "";
const id = (testid) => `[data-testid="${testid}"]`;

try {
  const page = await app.firstWindow();
  const captureUi = async () => {
    seenUi += await page.evaluate(
      () =>
        document.documentElement.outerHTML +
        [...document.querySelectorAll("input,select,textarea")]
          .map((el) => el.value)
          .join("\n"),
    );
  };
  // 包一层 IPC 处理函数，记录发给渲染进程的全部返回与错误。
  await app.evaluate(({ ipcMain, BrowserWindow }) => {
    globalThis.__ipcLog = [];
    const handler = ipcMain._invokeHandlers.get("wordhub:invoke");
    ipcMain.removeHandler("wordhub:invoke");
    ipcMain.handle("wordhub:invoke", async (event, request) => {
      try {
        const result = await handler(event, request);
        globalThis.__ipcLog.push(
          `${request.command} ${JSON.stringify(result)}`,
        );
        return result;
      } catch (error) {
        globalThis.__ipcLog.push(`${request.command} ERROR ${error?.stack}`);
        throw error;
      }
    });
    const contents = BrowserWindow.getAllWindows()[0].webContents;
    const send = contents.send.bind(contents);
    contents.send = (channel, ...args) => {
      globalThis.__ipcLog.push(`event ${JSON.stringify(args)}`);
      send(channel, ...args);
    };
  });

  // ── 1. 扫描 ───────────────────────────────────────────────
  await page.click(id("rail-settings"));
  await page.waitForSelector(id("provider-deepseek"));
  await page.click(id("provider-add-btn"));
  await page.click(id("add-mode-ccswitch"));
  await page.waitForSelector(id("ccs-candidate-claude:c1"));
  const panel = await page.textContent(id("ccs-panel"));
  check("显示来源路径", panel.includes(dbFile), panel);
  check(
    "列出四个候选",
    (await page.locator('[data-testid^="ccs-candidate-"]').count()) === 4,
  );
  const claudeText = await page.textContent(id("ccs-candidate-claude:c1"));
  check(
    "候选显示名称、应用、协议、去掉 /v1 的地址、密钥末四位与当前使用",
    ["Relay One", "Claude Code", "Anthropic", origin, "AAAA", "当前使用"].every(
      (part) => claudeText.includes(part),
    ) && !claudeText.includes(`${origin}/v1`),
    claudeText,
  );
  check(
    "非本机 http 地址有明文警告，本机地址没有",
    (await page.textContent(id("ccs-candidate-claude-desktop:plain"))).includes(
      "明文",
    ) && !claudeText.includes("明文"),
  );
  check(
    "默认都不勾选且不能导入",
    (await page.locator('[data-testid^="ccs-check-"]:checked').count()) === 0 &&
      (await page.isDisabled(id("ccs-import"))),
  );
  await page.click(`${id("ccs-skipped")} summary`);
  const skipped = await page.textContent(id("ccs-skipped"));
  check(
    "跳过的配置各有原因",
    [
      "暂不支持该类型",
      "使用官方账号登录，没有可导入的 API 密钥",
      "不是有效的 JSON",
    ].every((reason) => skipped.includes(reason)),
    skipped,
  );
  check(
    "扫描没有在 CC Switch 目录留下文件",
    fs.readdirSync(ccsDir).join() === "cc-switch.db",
    fs.readdirSync(ccsDir).join(),
  );

  // ── 2. 选择模型 ───────────────────────────────────────────
  await page.check(id("ccs-check-codex:x1"));
  check(
    "没选模型时禁止导入并提示",
    (await page.isDisabled(id("ccs-import"))) &&
      (await page.textContent(id("ccs-panel"))).includes("选择至少一个模型"),
  );
  await page.fill('input[aria-label="为 本地中转 填写模型 ID"]', "hand-made");
  await page.press('input[aria-label="为 本地中转 填写模型 ID"]', "Enter");
  check(
    "手动填写的模型自动勾选",
    await page.isChecked(id("ccs-model-codex:x1-hand-made")),
  );

  await page.check(id("ccs-check-claude:c1"));
  check(
    "配置写明的模型默认勾选",
    await page.isChecked(id("ccs-model-claude:c1-claude-relay-main")),
  );
  await page.click(id("ccs-fetch-claude:c1"));
  await page.waitForSelector(id("ccs-model-claude:c1-filler-0"));
  check(
    "拉取模型时用候选自己的密钥",
    hits.some(
      (hit) => hit.url.startsWith("/v1/models") && hit.key === KEY_CLAUDE,
    ),
  );
  check(
    "拉取到的模型默认不勾选",
    !(await page.isChecked(id("ccs-model-claude:c1-filler-0"))),
  );
  await page.fill('input[aria-label="搜索 Relay One 的模型"]', "fast");
  check(
    "可搜索模型",
    (await page.locator('[data-testid^="ccs-model-claude:c1-"]').count()) === 1,
  );
  await page.check(id("ccs-model-claude:c1-claude-relay-fast"));

  await page.check(id("ccs-check-claude:echo"));
  await page.click(id("ccs-fetch-claude:echo"));
  await page.waitForSelector(
    `${id("ccs-candidate-claude:echo")} [role="alert"]`,
  );
  await captureUi();
  await page.uncheck(id("ccs-check-claude:echo"));

  // ── 3. 窄窗口与深浅色 ─────────────────────────────────────
  await page.evaluate(() => document.fonts.ready);
  const overflowCheck = async (label) => {
    for (const [w, h] of [
      [1080, 720],
      [1440, 940],
    ]) {
      await app.evaluate(
        ({ BrowserWindow }, size) =>
          BrowserWindow.getAllWindows()[0].setSize(size[0], size[1]),
        [w, h],
      );
      for (const theme of ["light", "dark"]) {
        await page.evaluate((value) => {
          document.documentElement.dataset.theme = value;
        }, theme);
        await page.waitForTimeout(300);
        const overflow = await page.evaluate(() => {
          const scroller = document.querySelector('[data-testid="settings"]');
          const tab = scroller?.querySelector('[role="tabpanel"]');
          const main = scroller?.querySelector(".provider-main");
          return Math.max(
            ...[scroller, tab, main].map((el) =>
              el ? el.scrollWidth - el.clientWidth : 999,
            ),
          );
        });
        check(
          `${label} ${w}x${h} ${theme} 无横向溢出`,
          overflow <= 1,
          `overflow=${overflow}`,
        );
        if (w === 1080) {
          await page
            .locator(".provider-main")
            .evaluate((el) => el.scrollIntoView({ block: "start" }));
          await page.screenshot({
            path: path.join(shots, `${label}-${theme}.png`),
          });
        }
      }
    }
  };
  await overflowCheck("ccswitch");

  // ── 4. 导入 ───────────────────────────────────────────────
  await page.click(id("ccs-import"));
  await page.waitForSelector(id("ccs-result-claude:c1"));
  const resultText =
    (await page.textContent(id("ccs-result-claude:c1"))) +
    (await page.textContent(id("ccs-result-codex:x1")));
  check(
    "逐项显示结果；非 ASCII 名称用主机名生成 ID",
    resultText.includes("已导入为 cc-relay-one") &&
      resultText.includes("已导入为 cc-127-0-0-1"),
    resultText,
  );
  await page.waitForSelector(id("provider-cc-relay-one"));
  await page.waitForSelector(
    `${id("ccs-candidate-claude:c1")} :text("已导入")`,
  );
  check("重新扫描后标记为已导入", true);
  const stored = fs.readFileSync(
    path.join(userData, "credentials.json"),
    "utf8",
  );
  check(
    "密钥已加密保存，文件里没有明文",
    Object.keys(JSON.parse(stored)).sort().join() ===
      "cc-127-0-0-1,cc-relay-one" && leaked(stored).length === 0,
    Object.keys(JSON.parse(stored)).join(),
  );
  const modelsJson = fs.readFileSync(
    path.join(userData, "models.json"),
    "utf8",
  );
  check(
    "模型配置记录来源且不含密钥",
    modelsJson.includes("claude:c1") && leaked(modelsJson).length === 0,
  );
  await captureUi();

  // ── 5. 详情页：来源、余额、单模型测试、协议检测 ───────────
  await page.click(id("ccs-inspect"));
  const detail = id("provider-detail-cc-relay-one");
  await page.waitForSelector(detail);
  check(
    "选中第一个成功项，并显示来源与已保存密钥",
    (await page.textContent(detail)).includes("来自 CC Switch") &&
      (await page.textContent(detail)).includes("密钥已加密保存"),
  );
  await page.click(id("provider-balance-btn"));
  await page.waitForSelector(`${id("provider-balance")}:has-text("12.5 USD")`);
  check(
    "余额按需查询",
    (await page.textContent(id("provider-balance"))).includes("测试套餐"),
  );
  await openAdvanced(page, "cc-relay-one");
  await page.click(id("test-model-claude-relay-main"));
  await page.waitForSelector(
    `${id("test-model-result-claude-relay-main")}.is-ok`,
    { timeout: 30000 },
  );
  check(
    "单模型测试显示耗时",
    /\d+ ms/u.test(
      await page.textContent(id("test-model-result-claude-relay-main")),
    ),
  );
  await page.click(id("test-model-claude-relay-fast"));
  await page.waitForSelector(
    `${id("test-model-result-claude-relay-fast")}.is-error`,
    { timeout: 60000 },
  );
  check(
    "单模型测试显示失败原因",
    (
      await page.textContent(id("test-model-result-claude-relay-fast"))
    ).includes("该模型暂不可用"),
  );
  await overflowCheck("detail");

  await page.click(id("provider-cc-127-0-0-1"));
  await openAdvanced(page, "cc-127-0-0-1");
  await page.click('button[aria-label="编辑本地中转"]');
  hits.length = 0;
  await page.click(id("probe-endpoint"));
  await page.waitForSelector(id("probe-results"), { timeout: 30000 });
  check(
    "协议检测用已保存密钥发三次请求并列出三种结果",
    hits.length === 3 &&
      hits.every((hit) => hit.key === KEY_CODEX) &&
      (await page.locator('[data-testid^="probe-result-"]').count()) === 3 &&
      (await page.textContent(id("probe-results"))).includes("可用"),
    JSON.stringify(hits.map((hit) => hit.url)),
  );
  await page.selectOption(
    'select[aria-label="接口协议"]',
    "anthropic-messages",
  );
  await page.click(id("probe-adopt"));
  check(
    "可一键采用推荐协议",
    (await page.inputValue('select[aria-label="接口协议"]')) ===
      "openai-completions",
  );
  await page.click('button:has-text("保存修改")');
  await page.waitForSelector(id("provider-detail-cc-127-0-0-1"));
  check(
    "编辑保存后来源仍在",
    (await page.locator(id("provider-origin")).count()) === 1,
  );

  // ── 6. 分配给角色 ─────────────────────────────────────────
  await page.click(id("agent-assign-model-writer"));
  await page.click(
    `${id("model-picker-popover")} [data-model-value="cc-relay-one/claude-relay-main"]`,
  );
  await page.waitForSelector(
    `${id("agent-assign-model-writer")}[data-value="cc-relay-one/claude-relay-main"]`,
  );
  check("导入的模型可分配给写手", true);

  // ── 7. 换密钥后更新同一服务商 ─────────────────────────────
  {
    const db = new DatabaseSync(dbFile);
    db.prepare("UPDATE providers SET settings_config = ? WHERE id = 'c1'").run(
      claudeConfig(KEY_CLAUDE_NEW),
    );
    db.close();
  }
  await page.click(id("provider-cc-relay-one"));
  await openAdvanced(page, "cc-relay-one");
  await page.click(id("ccs-update"));
  await page.waitForSelector(`${detail} :text("已从 CC Switch 更新")`);
  hits.length = 0;
  await page.click(id("test-model-claude-relay-main"));
  await page.waitForSelector(
    `${id("test-model-result-claude-relay-main")}.is-ok`,
    { timeout: 30000 },
  );
  check(
    "详情页更新后使用新密钥，模型不变",
    hits.some((hit) => hit.key === KEY_CLAUDE_NEW) &&
      (await page.locator(id("test-model-claude-relay-fast")).count()) === 1,
  );

  await page.click(id("provider-add-btn"));
  await page.click(id("add-mode-ccswitch"));
  await page.check(id("ccs-check-claude:c1"));
  await page.fill(
    'input[aria-label="为 Relay One 填写模型 ID"]',
    "added-later",
  );
  await page.press('input[aria-label="为 Relay One 填写模型 ID"]', "Enter");
  await page.click(id("ccs-import"));
  await page.waitForSelector(id("ccs-result-claude:c1"));
  const updated = await page.textContent(id("ccs-result-claude:c1"));
  await page.click(id("ccs-inspect"));
  await openAdvanced(page, "cc-relay-one");
  await page.waitForSelector(id("test-model-added-later"));
  check(
    "再次导入为更新：不新建服务商，模型取并集，角色分配不变",
    updated.includes("已更新 cc-relay-one") &&
      (await page
        .locator('.provider-sidebar [data-testid^="provider-cc-"]')
        .count()) === 2 &&
      (await page.locator(id("test-model-claude-relay-fast")).count()) === 1 &&
      (await page.getAttribute(
        id("agent-assign-model-writer"),
        "data-value",
      )) === "cc-relay-one/claude-relay-main",
    updated,
  );
  await captureUi();

  // ── 8. 找不到 CC Switch ───────────────────────────────────
  await app.evaluate(
    (_electronModule, dir) => {
      process.env.WORDHUB_CC_SWITCH_DIR = dir;
    },
    path.join(ccsDir, "missing"),
  );
  await page.click(id("provider-add-btn"));
  await page.click(id("add-mode-ccswitch"));
  await page.waitForSelector(id("ccs-empty"));
  check("没有 CC Switch 时说明去处", true);

  // ── 9. 明文密钥检查 ───────────────────────────────────────
  const ipcLog = await app.evaluate(() => globalThis.__ipcLog);
  const commands = new Set(ipcLog.map((line) => line.split(" ")[0]));
  check(
    "已记录到相关 IPC 返回",
    [
      "settings.scanCcSwitch",
      "settings.ccSwitchModels",
      "settings.importCcSwitch",
      "settings.providers",
      "settings.probeEndpoint",
      "settings.providerBalance",
      "settings.testConnection",
    ].every((command) => commands.has(command)),
    [...commands].join(),
  );
  const badIpc = ipcLog.filter((line) => leaked(line).length > 0);
  check(
    "全部 IPC 返回里没有明文密钥",
    badIpc.length === 0,
    badIpc.map((line) => line.split(" ")[0]).join(),
  );
  check("界面里没有明文密钥", leaked(seenUi).length === 0);
  check("主进程日志里没有明文密钥", leaked(mainLog).length === 0);
} catch (error) {
  total += 1;
  problems.push(String(error?.stack ?? error));
}
await closeApp(app);
relay.closeAllConnections();
relay.close();
await Promise.all(
  [userData, ccsDir].map((dir) =>
    fs.promises
      .rm(dir, { recursive: true, force: true, maxRetries: 5 })
      .catch(() => undefined),
  ),
);
for (const problem of problems) console.error(`未通过：${problem}`);
console.log(`截图：${shots}`);
console.log(`${total - problems.length}/${total} 通过`);
process.exit(problems.length ? 1 : 0);
