// Provider 与 Model 设置的 Electron 端到端全量验收：
// 三分区导航、预设搜索与 Base URL 覆写/恢复、服务商模型管理（搜索/隐藏/置顶/远程同步/手动追加）、
// 自定义服务商新建/编辑、上下文长度自动检测与就地编辑、可搜索 ModelPicker、作用域重置、侧栏双向同步、启停移除、重启保留与 1080p/1440p 亮暗零溢出。
import { createRequire } from "node:module";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { _electron } from "playwright";
import { closeApp } from "./lib/close-app.mjs";
import { openAdvanced } from "./lib/open-advanced.mjs";

const root = path.resolve(import.meta.dirname, "..");
const electronBinary = createRequire(import.meta.url)("electron");
const userData = fs.mkdtempSync(
  path.join(os.tmpdir(), "wordhub-providers-ud-"),
);
const storage = fs.mkdtempSync(path.join(os.tmpdir(), "wordhub-providers-st-"));
const env = { ...process.env, WORDHUB_MOCK: "1", WORDHUB_WORKSPACE_ROOT: root };
delete env.ELECTRON_RUN_AS_NODE;
delete env.DEEPSEEK_API_KEY;
delete env.OPENAI_API_KEY;
const problems = [];
const check = (name, ok, detail) => {
  if (!ok) problems.push(detail ? `${name}: ${detail}` : name);
};

async function launch() {
  const app = await _electron.launch({
    executablePath: electronBinary,
    args: [
      "--lang=zh-CN",
      path.join(root, "out/main/index.js"),
      `--user-data-dir=${userData}`,
    ],
    cwd: root,
    env: { ...env, WORDHUB_STORAGE_ROOT: storage },
  });
  const page = await app.firstWindow();
  await page.click('[data-testid="rail-settings"]');
  await page.waitForSelector('[data-testid="provider-deepseek"]');
  return { app, page };
}

// 模拟服务商的 /models 接口，验证“从接口获取模型”。
let seenAuth = "";
// 上下文探测：记录每个模型收到的请求数，并按模型给出不同的报错。
const contextProbes = {};
let slowReplied = false;
const contextErrors = {
  "probe-model": "This model's maximum context length is 65536 tokens.",
  "slow-model": "This model's maximum context length is 99999 tokens.",
  "limit-model": "Range of max_tokens should be [1, 8192]",
};
const modelServer = http.createServer((req, res) => {
  if (req.url === "/v1/models" || req.url === "/models") {
    seenAuth = req.headers.authorization ?? "";
    res.writeHead(200, { "content-type": "application/json" });
    res.end(
      JSON.stringify({
        data: [
          { id: "gpt-4o-mini" },
          {
            id: "vendor/think-pro",
            context_length: 200000,
            pricing: { prompt: "0.000002", completion: "0.000008" },
            supported_parameters: ["reasoning"],
          },
          { id: "mystery-model" },
        ],
      }),
    );
    return;
  }
  if (req.url === "/v1/chat/completions") {
    let body = "";
    req.on("data", (chunk) => {
      body += chunk;
    });
    req.on("end", () => {
      const { model } = JSON.parse(body);
      contextProbes[model] = (contextProbes[model] ?? 0) + 1;
      const reply = () => {
        res.writeHead(400, { "content-type": "application/json" });
        res.end(
          JSON.stringify({
            error: { message: contextErrors[model] ?? "bad request" },
          }),
        );
        if (model === "slow-model") slowReplied = true;
      };
      setTimeout(reply, model === "slow-model" ? 1500 : 0);
    });
    return;
  }
  res.writeHead(404).end();
});
await new Promise((resolve) => modelServer.listen(0, "127.0.0.1", resolve));
const modelBase = `http://127.0.0.1:${modelServer.address().port}/v1`;
const modelBaseNoV1 = `http://127.0.0.1:${modelServer.address().port}`;

let { app, page } = await launch();
try {
  // ── 1. 三分区标签切换 ───────────────────────────────────────
  await page.waitForSelector('[data-testid="provider-detail-deepseek"]');
  check(
    "默认 DeepSeek 未配置密钥",
    (
      await page.textContent('[data-testid="provider-detail-deepseek"]')
    ).includes("尚未配置密钥") &&
      (await page.textContent('[data-testid="provider-deepseek"]')).includes(
        "尚未配置密钥",
      ),
  );
  await page.click('[data-testid="settings-tab-writing"]');
  await page.waitForSelector('[data-testid="latex-engine"]');
  await page.click('[data-testid="settings-tab-appearance"]');
  await page.waitForSelector('[data-testid="theme-dark"]');
  await page.click('[data-testid="settings-tab-models"]');
  await page.waitForSelector('[data-testid="provider-settings"]');
  check("设置页三分区标签切换正常", true);

  // ── 2. 添加预设服务商、覆写 Base URL、管理模型可见性/置顶/手动追加 ──
  await page.click('[data-testid="provider-add-btn"]');
  await page.waitForSelector('[data-testid="add-provider-panel"]');
  const presetText = await page.textContent('[data-testid="preset-list"]');
  check(
    "预设目录含 OpenAI / Anthropic / OpenRouter",
    ["OpenAI", "Anthropic", "OpenRouter"].every((label) =>
      presetText.includes(label),
    ),
  );
  await page.fill('input[aria-label="搜索预设服务商"]', "openai");
  await page.click('[data-testid="preset-add-openai"]');
  await page.waitForSelector('[data-testid="provider-detail-openai"]');
  await openAdvanced(page, "openai");

  // 预设覆写 Base URL
  await page.fill(
    'input[aria-label="OpenAI Base URL"]',
    "https://relay.example.com/v1",
  );
  await page.click(
    '[data-testid="provider-detail-openai"] button:has-text("保存地址")',
  );
  await page.waitForSelector(
    '[data-testid="provider-detail-openai"] :text("已自定义中转地址")',
  );
  check("预设支持自定义中转 Base URL", true);

  // 置顶 gpt-4o-mini、筛选并隐藏 gpt-4.1、手动追加 openai-extra-1 后再删除
  await page.fill('input[aria-label="筛选服务商模型"]', "gpt-4o-mini");
  await page.click('button[aria-label="置顶模型 gpt-4o-mini"]');
  await page.waitForFunction(
    () =>
      document
        .querySelector('button[aria-label="置顶模型 gpt-4o-mini"]')
        ?.getAttribute("aria-pressed") === "true",
    null,
    { timeout: 5000 },
  );
  await page.fill('input[aria-label="筛选服务商模型"]', "gpt-4.1");
  await page.click('input[aria-label="显示模型 gpt-4.1"]');
  await page.waitForFunction(
    () =>
      document
        .querySelector('[data-testid="provider-models-manager"]')
        ?.textContent?.includes("选择器可见"),
    null,
    { timeout: 5000 },
  );
  await page.click('[data-testid="provider-add-model-btn"]');
  await page.fill('input[aria-label="新增模型ID"]', "openai-extra-1");
  await page.click(
    '[data-testid="add-extra-model-form"] button:has-text("确认添加")',
  );
  await page.fill('input[aria-label="筛选服务商模型"]', "openai-extra-1");
  await page.waitForSelector(
    '[data-testid="provider-model-row-openai-extra-1"]',
  );
  await page.click('button[aria-label="删除模型 openai-extra-1"]');
  await page.waitForSelector(
    '[data-testid="provider-model-row-openai-extra-1"]',
    { state: "detached" },
  );
  await page.fill('input[aria-label="筛选服务商模型"]', "");
  check("预设服务商模型置顶、隐藏、追加与删除正常", true);

  // ── 3. 自定义服务商新建、标签检查、右栏编辑、非法校验、密钥保存 ──
  await page.click('[data-testid="provider-add-btn"]');
  await page.click('[data-testid="add-mode-custom"]');
  await page.fill('input[aria-label="Provider ID"]', "my-gateway");
  await page.fill('input[aria-label="Provider 名称"]', "我的网关");
  await page.fill('input[aria-label="Base URL"]', "https://llm.example.com/v1");
  const row0Text = await page.textContent('[data-testid="model-row-0"]');
  check(
    "模型表单行具备清晰字段标签",
    row0Text.includes("模型 ID") &&
      row0Text.includes("输入价") &&
      row0Text.includes("思考能力"),
    row0Text,
  );
  await page.fill('input[aria-label="模型ID-0"]', "writer-1");
  await page.fill('input[aria-label="显示名-0"]', "写作一号");
  await page.fill('input[aria-label="输入价格-0"]', "1");
  await page.fill('input[aria-label="输出价格-0"]', "2");
  await page.selectOption('select[aria-label="思考档位-0"]', "auto");
  await page.click('button:has-text("添加模型行")');
  await page.fill('input[aria-label="模型ID-1"]', "plain");
  await page.click('button:has-text("添加自定义服务商")');
  await page.waitForSelector('[data-testid="provider-detail-my-gateway"]');
  const unpricedText = await page
    .textContent('[data-testid="unpriced-my-gateway"]')
    .catch(() => "");
  check(
    "没填价格的模型被标为价格未知，填了的不标",
    unpricedText.includes("plain") && !unpricedText.includes("writer-1"),
    unpricedText,
  );

  // 右栏就地编辑
  await openAdvanced(page, "my-gateway");
  await page.click('button[aria-label="编辑我的网关"]');
  check(
    "编辑时 ID 不可改",
    await page.locator('input[aria-label="Provider ID"]').isDisabled(),
  );
  await page.fill('input[aria-label="输入价格-1"]', "0.5");
  await page.fill('input[aria-label="输出价格-1"]', "1.5");
  await page.click('button:has-text("保存修改")');
  await page.waitForFunction(
    () => !document.querySelector('[data-testid="unpriced-my-gateway"]'),
    null,
    { timeout: 5000 },
  );
  check("编辑后价格未知提示消失", true);

  // 非法输入校验
  await page.click('[data-testid="provider-add-btn"]');
  await page.click('[data-testid="add-mode-custom"]');
  await page.fill('input[aria-label="Provider ID"]', "Bad ID");
  await page.fill('input[aria-label="Base URL"]', "https://x.example.com");
  await page.fill('input[aria-label="模型ID-0"]', "m1");
  await page.click('button:has-text("添加自定义服务商")');
  await page.waitForSelector('[role="alert"]');
  check(
    "非法 ID 被拒绝",
    (await page.textContent('[role="alert"]')).includes("Provider ID"),
  );
  await page.click('button[aria-label="关闭添加服务商面板"]');

  // 保存密钥
  await page.click('[data-testid="provider-my-gateway"]');
  await page.fill('input[aria-label="我的网关 API key"]', "test-key-123");
  await page.click(
    '[data-testid="provider-detail-my-gateway"] button:has-text("保存")',
  );
  await page.waitForSelector(
    '[data-testid="provider-detail-my-gateway"] :text("密钥已加密保存")',
  );

  // ── 4. 角色模型分配：可搜索分组 ModelPicker、置顶分组、隐藏展开、批量切换、单角色重置 ──
  const names = await page.$$eval(".model-table .mt-name", (e) =>
    e.map((x) => x.textContent),
  );
  check(
    "模型分配含史官（原观察者）",
    names.includes("史官") && !names.includes("观察者") && names.length >= 5,
    names.join(","),
  );
  check(
    "未配置密钥的默认角色显示未配密钥提醒",
    (
      await page.textContent('[data-testid="agent-assign-model-writer"]')
    ).includes("未配密钥"),
  );

  // 打开写手选择器验证分组与搜索
  await page.click('[data-testid="agent-assign-model-writer"]');
  await page.waitForSelector('[data-testid="model-picker-popover"]');
  const pickerGroupIds = await page
    .locator('[data-testid="model-picker-popover"] [data-testid^="mp-group-"]')
    .evaluateAll((els) => els.map((el) => el.getAttribute("data-testid")));
  check(
    "选择器含常用置顶与各已启用 Provider 分组",
    [
      "mp-group-pinned",
      "mp-group-deepseek",
      "mp-group-openai",
      "mp-group-my-gateway",
    ].every((id) => pickerGroupIds.includes(id)),
    pickerGroupIds.join(","),
  );
  // 可展开 OpenAI 里隐藏的 gpt-4.1
  await page.click(
    '[data-testid="mp-group-openai"] button:has-text("展开其余 1 个隐藏模型")',
  );
  await page.waitForSelector(
    '[data-testid="mp-group-openai"] [data-model-value="openai/gpt-4.1"]',
  );
  // 搜索并选中 my-gateway/writer-1
  await page.fill('input[aria-label="搜索可选模型"]', "写作");
  const filteredOpts = await page
    .locator('[data-testid="model-picker-popover"] [role="option"]')
    .evaluateAll((els) => els.map((el) => el.getAttribute("data-model-value")));
  check(
    "搜索筛选只保留匹配模型",
    filteredOpts.includes("my-gateway/writer-1") &&
      !filteredOpts.includes("deepseek/deepseek-v4-pro"),
    filteredOpts.join(","),
  );
  await page.click(
    '[data-testid="model-picker-popover"] [data-model-value="my-gateway/writer-1"]',
  );
  await page.waitForFunction(
    () =>
      document
        .querySelector('[data-testid="agent-assign-model-writer"]')
        ?.getAttribute("data-value") === "my-gateway/writer-1",
    null,
    { timeout: 5000 },
  );
  check(
    "切换为已配密钥模型后未配密钥警告消失，且显示全局作用域",
    !(
      await page.textContent('[data-testid="agent-assign-model-writer"]')
    ).includes("未配密钥") &&
      (await page.textContent('[data-testid="agent-scope-writer"]')) === "全局",
  );

  // 全部角色统一切换 + 单角色重置
  await page.click('[data-testid="bulk-agent-model-picker"]');
  await page.click(
    '[data-testid="model-picker-popover"] [data-model-value="my-gateway/plain"]',
  );
  await page.waitForFunction(
    () =>
      [
        ...document.querySelectorAll(
          '.model-table li button[aria-haspopup="listbox"]',
        ),
      ].every((btn) => btn.getAttribute("data-value") === "my-gateway/plain"),
    null,
    { timeout: 5000 },
  );
  await page.click('[data-testid="agent-reset-editor"]');
  await page.waitForFunction(
    () =>
      document.querySelector('[data-testid="agent-scope-editor"]')
        ?.textContent === "默认",
    null,
    { timeout: 5000 },
  );
  check("批量统一切换与单角色重置均生效", true);

  // 把写手切回 writer-1
  await page.click('[data-testid="agent-assign-model-writer"]');
  await page.click(
    '[data-testid="model-picker-popover"] [data-model-value="my-gateway/writer-1"]',
  );
  await page.waitForFunction(
    () =>
      document
        .querySelector('[data-testid="agent-assign-model-writer"]')
        ?.getAttribute("data-value") === "my-gateway/writer-1",
    null,
    { timeout: 5000 },
  );

  // ── 5. 侧栏与设置页双向同步 ─────────────────────────────────
  await page.click('[data-testid="rail-workspace"]');
  await page.waitForSelector('[data-testid="agent-writer"]', { timeout: 5000 });
  check(
    "侧栏 Agent 列表包含史官",
    (await page.locator('[data-testid="agent-observer"]').count()) === 1,
  );
  await page.click('[data-testid="agent-model-writer"]');
  await page.click('[data-testid="sidebar-model-picker-writer"]');
  await page.click(
    '[data-testid="model-picker-popover"] [data-model-value="my-gateway/plain"]',
  );
  await page.waitForFunction(
    () =>
      document
        .querySelector('[data-testid="agent-model-writer"]')
        ?.textContent?.includes("plain"),
    null,
    { timeout: 5000 },
  );
  await page.click('[data-testid="rail-settings"]');
  await page.waitForFunction(
    () =>
      document
        .querySelector('[data-testid="agent-assign-model-writer"]')
        ?.getAttribute("data-value") === "my-gateway/plain",
    null,
    { timeout: 5000 },
  );
  check("侧栏切换模型后设置页同步", true);
  await page.click('[data-testid="agent-assign-model-writer"]');
  await page.click(
    '[data-testid="model-picker-popover"] [data-model-value="my-gateway/writer-1"]',
  );
  await page.click('[data-testid="rail-workspace"]');
  await page.waitForFunction(
    () =>
      document
        .querySelector('[data-testid="agent-model-writer"]')
        ?.textContent?.includes("writer-1"),
    null,
    { timeout: 5000 },
  );
  check("设置页切换模型后侧栏同步", true);
  await page.fill('[data-testid="composer-input"]', "@写手 ");
  const composerShowsModel = await page
    .waitForFunction(
      () =>
        document
          .querySelector('[data-testid="composer-model"]')
          ?.textContent?.includes("writer-1"),
      null,
      { timeout: 5000 },
    )
    .then(
      () => true,
      () => false,
    );
  check(
    "输入框下方显示实际配置的模型",
    composerShowsModel,
    await page.textContent('[data-testid="composer-model"]'),
  );
  await page.fill('[data-testid="composer-input"]', "");

  // ── 6. 1080x720 与 1440x940 亮/暗双主题零横向溢出检查 ──────
  await page.click('[data-testid="rail-settings"]');
  await page.getByTestId("provider-settings").waitFor();
  await page.evaluate(() => document.fonts.ready);
  for (const [w, h] of [
    [1080, 720],
    [1440, 940],
  ]) {
    await app.evaluate(
      ({ BrowserWindow }, size) => {
        BrowserWindow.getAllWindows()[0].setSize(size[0], size[1]);
      },
      [w, h],
    );
    for (const theme of ["light", "dark"]) {
      await page.evaluate((t) => {
        document.documentElement.dataset.theme = t;
      }, theme);
      await page.evaluate(
        () =>
          new Promise((resolve) =>
            requestAnimationFrame(() => requestAnimationFrame(resolve)),
          ),
      );
      const overflow = await page.evaluate(() => {
        const scroller = document.querySelector('[data-testid="settings"]');
        const panel = scroller?.querySelector('[role="tabpanel"]');
        if (!scroller || !panel) return -1;
        return Math.max(
          scroller.scrollWidth - scroller.clientWidth,
          panel.scrollWidth - panel.clientWidth,
        );
      });
      check(
        `设置页 ${w}x${h} ${theme} 无横向溢出`,
        overflow >= 0 && overflow <= 1,
        `overflow=${overflow}`,
      );
    }
  }
} catch (error) {
  problems.push(String(error?.stack ?? error));
}
await closeApp(app);

// ── 7. 重启后保留所有设置 + 预设远程同步/恢复默认 + 停用移除保护 ──
({ app, page } = await launch());
try {
  check(
    "重启后自定义 Provider 仍在",
    (await page.locator('[data-testid="provider-my-gateway"]').count()) === 1,
  );
  await page.click('[data-testid="provider-my-gateway"]');
  check(
    "重启后密钥仍在",
    (
      await page.textContent('[data-testid="provider-detail-my-gateway"]')
    ).includes("密钥已加密保存"),
  );
  check(
    "重启后写手模型保留",
    (await page
      .locator('[data-testid="agent-assign-model-writer"]')
      .getAttribute("data-value")) === "my-gateway/writer-1",
  );

  // 重启后 OpenAI 自定义 Base URL 保留，测试恢复默认
  await page.click('[data-testid="provider-openai"]');
  await page.waitForSelector('[data-testid="provider-detail-openai"]');
  await openAdvanced(page, "openai");
  check(
    "重启后预设自定义中转地址保留",
    (await page.locator('input[aria-label="OpenAI Base URL"]').inputValue()) ===
      "https://relay.example.com/v1",
  );
  await page.click(
    '[data-testid="provider-detail-openai"] button:has-text("恢复默认")',
  );
  await page.waitForFunction(
    () =>
      !document
        .querySelector('[data-testid="provider-detail-openai"]')
        ?.textContent?.includes("已自定义中转地址"),
    null,
    { timeout: 5000 },
  );
  check("预设恢复默认 Base URL 成功", true);

  // 预设服务商：通过不带 /v1 根地址触发 404 回退探测并远程追加模型
  await page.click('[data-testid="provider-deepseek"]');
  await openAdvanced(page, "deepseek");
  await page.fill('input[aria-label="DeepSeek Base URL"]', modelBaseNoV1);
  await page.click(
    '[data-testid="provider-detail-deepseek"] button:has-text("保存地址")',
  );
  await page.waitForSelector(
    '[data-testid="provider-detail-deepseek"] :text("已自定义中转地址")',
  );
  await page.click('[data-testid="provider-sync-models-btn"]');
  await page.click('button:has-text("拉取 /models 列表")');
  await page.waitForSelector('[data-testid="remote-models"]');
  await page.click('[data-testid="remote-models"] button:has-text("清空")');
  await page.check('input[aria-label="选择模型 mystery-model"]');
  await page.click('button:has-text("添加选中的 1 个模型")');
  await page.fill('input[aria-label="筛选服务商模型"]', "mystery-model");
  await page.waitForSelector(
    '[data-testid="provider-model-row-mystery-model"]',
  );
  await page.click('button[aria-label="删除模型 mystery-model"]');
  await page.waitForSelector(
    '[data-testid="provider-model-row-mystery-model"]',
    {
      state: "detached",
    },
  );
  await page.fill('input[aria-label="筛选服务商模型"]', "");
  await page.click(
    '[data-testid="provider-detail-deepseek"] button:has-text("恢复默认")',
  );
  check("预设支持远程 /models 同步追加与删除", true);

  // 在用服务商不能停用
  await page.click('[data-testid="provider-my-gateway"]');
  await page.click('input[aria-label="启用我的网关"]');
  await page.waitForFunction(
    () =>
      document
        .querySelector('[data-testid="provider-detail-my-gateway"]')
        ?.textContent?.includes("正在使用该服务商"),
    null,
    { timeout: 5000 },
  );
  check(
    "在用的服务商不能停用",
    await page.isChecked('input[aria-label="启用我的网关"]'),
  );

  // 新建自定义服务商 + 从接口获取模型
  await page.click('[data-testid="provider-add-btn"]');
  await page.click('[data-testid="add-mode-custom"]');
  await page.fill('input[aria-label="Provider ID"]', "local-gw");
  await page.fill('input[aria-label="Provider 名称"]', "本地网关");
  await page.fill('input[aria-label="Base URL"]', modelBase);
  await page.fill('input[aria-label="自定义服务商API key"]', "sk-local-test");
  await page.click('button:has-text("从接口获取模型")');
  await page.waitForSelector('[data-testid="remote-models"]');
  check(
    "获取模型时带上表单里的密钥",
    seenAuth === "Bearer sk-local-test",
    seenAuth,
  );
  const listed = await page
    .locator('[data-testid="remote-models"] .mono')
    .allTextContents();
  check("接口模型全部列出", listed.length === 3, listed.join(","));
  await page.click('button:has-text("添加选中的 3 个模型")');
  const ids = await Promise.all(
    [0, 1, 2].map((i) =>
      page.locator(`input[aria-label="模型ID-${i}"]`).inputValue(),
    ),
  );
  check(
    "选中的模型填入表单，替换空白行",
    ids.join(",") === "gpt-4o-mini,mystery-model,vendor/think-pro",
    ids.join(","),
  );
  const thinkRow = ids.indexOf("vendor/think-pro");
  check(
    "接口声明思考的模型自动设为支持思考",
    (await page
      .locator(`select[aria-label="思考档位-${thinkRow}"]`)
      .inputValue()) !== "none",
  );
  check(
    "接口给出的上下文长度被回填",
    (await page
      .locator(`input[aria-label="上下文长度-${thinkRow}"]`)
      .inputValue()) === "200000",
  );
  await page.selectOption(`select[aria-label="思考档位-${thinkRow}"]`, "max");
  await page.click('button:has-text("添加自定义服务商")');
  await page.waitForSelector('[data-testid="provider-detail-local-gw"]');
  check(
    "表单里的密钥随服务商一起保存",
    (
      await page.textContent('[data-testid="provider-detail-local-gw"]')
    ).includes("密钥已加密保存"),
  );
  check(
    "价格未知只标没匹配上的模型",
    (
      await page
        .textContent('[data-testid="unpriced-local-gw"]')
        .catch(() => "")
    ).includes("mystery-model") &&
      !(await page.textContent('[data-testid="unpriced-local-gw"]')).includes(
        "gpt-4o-mini",
      ),
  );

  // 自定义思考最高档 max 在模型分配里可选
  await page.click('[data-testid="agent-assign-model-writer"]');
  await page.click(
    '[data-testid="model-picker-popover"] [data-model-value="local-gw/vendor/think-pro"]',
  );
  await page.waitForFunction(
    () =>
      [
        ...(document.querySelector('select[aria-label="写手思考强度"]')
          ?.options ?? []),
      ].some((o) => o.value === "max"),
    null,
    { timeout: 5000 },
  );
  check("最高档 max 出现在思考强度里", true);
  await page.click('[data-testid="agent-assign-model-writer"]');
  await page.click(
    '[data-testid="model-picker-popover"] [data-model-value="my-gateway/writer-1"]',
  );

  // 停用无人使用的服务商：分组从选择器消失；再启用恢复
  await page.click('[data-testid="provider-local-gw"]');
  await page.click('input[aria-label="启用本地网关"]');
  await page.waitForFunction(
    () =>
      document
        .querySelector('[data-testid="provider-detail-local-gw"]')
        ?.textContent?.includes("已停用"),
    null,
    { timeout: 5000 },
  );
  await page.click('[data-testid="agent-assign-model-writer"]');
  check(
    "停用后模型不再可选",
    (await page.locator('[data-testid="mp-group-local-gw"]').count()) === 0,
  );
  await page.keyboard.press("Escape");

  await page.click('input[aria-label="启用本地网关"]');
  await page.click('[data-testid="agent-assign-model-writer"]');
  await page.waitForSelector('[data-testid="mp-group-local-gw"]');
  check("重新启用后模型恢复", true);
  await page.keyboard.press("Escape");

  // 移除需要二次确认；取消后仍在，确认移除后写手回退到默认
  await page.click('[data-testid="provider-my-gateway"]');
  await openAdvanced(page, "my-gateway");
  await page.click(
    '[data-testid="provider-detail-my-gateway"] button:has-text("移除")',
  );
  await page.click(
    '[data-testid="provider-detail-my-gateway"] button:has-text("取消")',
  );
  check(
    "取消移除后服务商仍在",
    (await page.locator('[data-testid="provider-my-gateway"]').count()) === 1,
  );
  await page.click(
    '[data-testid="provider-detail-my-gateway"] button:has-text("移除")',
  );
  await page.click(
    '[data-testid="provider-detail-my-gateway"] button:has-text("确认移除")',
  );
  await page.waitForSelector('[data-testid="provider-my-gateway"]', {
    state: "detached",
  });
  await page
    .waitForFunction(
      () =>
        !document
          .querySelector('[data-testid="agent-assign-model-writer"]')
          ?.getAttribute("data-value")
          ?.startsWith("my-gateway"),
      null,
      { timeout: 5000 },
    )
    .catch(() => undefined);
  const after = await page
    .locator('[data-testid="agent-assign-model-writer"]')
    .getAttribute("data-value");
  check(
    "移除后写手回到默认模型",
    Boolean(after?.startsWith("deepseek/")),
    after,
  );
} catch (error) {
  problems.push(String(error?.stack ?? error));
}
await closeApp(app);

// ── 8. 上下文长度：失焦自动检测、手动值不被覆盖、就地编辑 ──────
const testId = (id) => `[data-testid="${id}"]`;
const waitText = (page, id, text) =>
  page.waitForFunction(
    ([selector, expected]) =>
      document.querySelector(selector)?.textContent?.includes(expected),
    [testId(id), text],
    { timeout: 8000 },
  );
/** 打开某个模型的上下文编辑框。 */
const openContext = async (page, provider, model) => {
  await page.click(testId(`provider-${provider}`));
  await page.waitForSelector(testId(`provider-detail-${provider}`));
  await openAdvanced(page, provider);
  await page.click(testId(`edit-context-${model}`));
  await page.waitForSelector(testId(`context-editor-${model}`));
};
({ app, page } = await launch());
try {
  await page.click(testId("provider-add-btn"));
  await page.click(testId("add-mode-custom"));
  await page.fill('input[aria-label="Provider ID"]', "ctx-gw");
  await page.fill('input[aria-label="Base URL"]', modelBase);
  const idInput = (index) =>
    page.locator(`input[aria-label="模型ID-${index}"]`);
  const contextInput = (index) =>
    page.locator(`input[aria-label="上下文长度-${index}"]`);

  await idInput(0).fill("probe-model");
  await idInput(0).blur();
  await waitText(page, "context-source-row-0", "探测得到");
  check(
    "失焦后自动检测并填入上下文",
    (await contextInput(0).inputValue()) === "65536",
    await contextInput(0).inputValue(),
  );
  await contextInput(0).fill("");
  await idInput(0).focus();
  await idInput(0).blur();
  await waitText(page, "context-source-row-0", "探测得到");
  check(
    "同一模型 ID 不重复发探测请求",
    contextProbes["probe-model"] === 1,
    String(contextProbes["probe-model"]),
  );

  await page.click('button:has-text("添加模型行")');
  await idInput(1).fill("slow-model");
  await idInput(1).blur();
  await waitText(page, "context-source-row-1", "正在检测");
  await contextInput(1).fill("32K");
  const deadline = Date.now() + 8000;
  while (!slowReplied && Date.now() < deadline) await page.waitForTimeout(100);
  await page.waitForTimeout(500);
  check(
    "晚到的检测结果不覆盖手动输入",
    slowReplied &&
      (await contextInput(1).inputValue()) === "32K" &&
      (await page.textContent(testId("context-source-row-1"))) === "手动填写",
    await contextInput(1).inputValue(),
  );

  await page.click('button:has-text("添加模型行")');
  await idInput(2).fill("limit-model");
  await idInput(2).blur();
  await waitText(page, "context-source-row-2", "未检测到，将按 128K 处理");
  check(
    "输出上限不会被当成上下文",
    (await contextInput(2).inputValue()) === "",
  );
  await contextInput(2).fill("很大");
  await waitText(page, "context-source-row-2", "200K");
  await page.click('button:has-text("添加自定义服务商")');
  await page.waitForSelector('[role="alert"]:has-text("上下文长度无效")');
  check("无效的上下文不能保存", true);
  await contextInput(2).fill("");
  await page.click('button:has-text("添加自定义服务商")');
  await page.waitForSelector(testId("provider-detail-ctx-gw"));
  await waitText(page, "context-source-probe-model", "探测得到");
  await waitText(page, "context-source-slow-model", "手动填写");
  await waitText(page, "edit-context-slow-model", "32K");
  await waitText(page, "context-source-limit-model", "默认值，未检测到");
  check("保存后列表标出上下文来源", true);

  await openContext(page, "ctx-gw", "limit-model");
  for (const theme of ["light", "dark"]) {
    await page.evaluate((value) => {
      document.documentElement.dataset.theme = value;
    }, theme);
    const overflow = await page.evaluate(() => {
      const panel = document.querySelector(
        '[data-testid="settings"] [role="tabpanel"]',
      );
      const editor = document.querySelector(".pm-context-editor");
      return Math.max(
        ...[panel, editor].map((el) =>
          el ? el.scrollWidth - el.clientWidth : 999,
        ),
      );
    });
    check(
      `上下文编辑框 ${theme} 无横向溢出`,
      overflow <= 1,
      `overflow=${overflow}`,
    );
  }
  await page.fill('input[aria-label="limit-model 的上下文长度"]', "1.5m");
  await page.click(testId("save-context-limit-model"));
  await waitText(page, "edit-context-limit-model", "1.5M");
  await waitText(page, "context-source-limit-model", "手动填写");

  await openContext(page, "ctx-gw", "slow-model");
  await page.click(testId("detect-context-slow-model"));
  await page.waitForFunction(
    () =>
      document.querySelector('input[aria-label="slow-model 的上下文长度"]')
        ?.value === "99999",
    null,
    { timeout: 8000 },
  );
  await page.keyboard.press("Tab");
  await page.click(testId("save-context-slow-model"));
  await waitText(page, "context-source-slow-model", "探测得到");
  check("列表里可以就地编辑与重新检测", true);

  // 预设自带的模型也能改。
  await openContext(page, "deepseek", "deepseek-v4-pro");
  await page.fill('input[aria-label="deepseek-v4-pro 的上下文长度"]', "300K");
  await page.keyboard.press("Enter");
  await waitText(page, "edit-context-deepseek-v4-pro", "300K");
} catch (error) {
  problems.push(String(error?.stack ?? error));
}
await closeApp(app);

// ── 9. 重启后上下文保留，恢复自动 ─────────────────────────────
({ app, page } = await launch());
try {
  await openContext(page, "deepseek", "deepseek-v4-pro");
  check(
    "重启后预设模型的上下文保留",
    (await page.textContent(testId("edit-context-deepseek-v4-pro"))).includes(
      "300K",
    ),
  );
  await page.click(testId("reset-context-deepseek-v4-pro"));
  await waitText(page, "context-source-deepseek-v4-pro", "目录匹配");

  await openContext(page, "ctx-gw", "limit-model");
  check(
    "重启后自定义模型的上下文保留",
    (await page.textContent(testId("edit-context-limit-model"))).includes(
      "1.5M",
    ),
  );
  await page.click(testId("reset-context-limit-model"));
  await waitText(page, "context-source-limit-model", "默认值，未检测到");
  await waitText(page, "edit-context-limit-model", "128K");
  check("恢复自动后回到目录值或默认值", true);
} catch (error) {
  problems.push(String(error?.stack ?? error));
}
await closeApp(app);
modelServer.close();
console.log(JSON.stringify({ ok: problems.length === 0, problems }, null, 2));
process.exit(problems.length ? 1 : 0);
