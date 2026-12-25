// 英文界面端到端（真实 Electron，mock 后台，不调用模型）：
// 设置里切换语言即时生效，草稿、当前会话保留，重启后记住；逐页扫描看得见的文字与
// aria-label / title / placeholder，除作者内容外不含汉字；旧会话的中文说明行、报错、任务行显示为英文；
// @Writer、Review 按钮与英文写章指令照常工作，发给后台的仍是中文角色名；默认语言跟随系统。
// 用法：npm run build:desktop && node scripts/i18n-e2e.mjs
import fs from "node:fs";
import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";
import { _electron } from "playwright";
import { closeApp } from "./lib/close-app.mjs";
import { electronBinary, mainArgs } from "./lib/electron-target.mjs";
import {
  seedOldSession,
  untranslated,
  writeChapters,
} from "./lib/seed-old-session.mjs";
import { projectStorage } from "./lib/seed-session.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const {
  ELECTRON_RUN_AS_NODE,
  DEEPSEEK_API_KEY: _key,
  ...cleanEnv
} = process.env;
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "wordhub-i18n-e2e-"));
const storageRoot = path.join(tmp, "appdata");
const novel = path.join(tmp, "Night Watch");
const thesis = path.join(tmp, "Thesis");
writeChapters(novel);
fs.mkdirSync(path.join(thesis, "chapters"), { recursive: true });
fs.writeFileSync(
  path.join(thesis, "main.tex"),
  "\\documentclass{article}\n\\begin{document}\nHello.\n\\end{document}\n",
);
const book = path.join(tmp, "City Records.txt");
fs.writeFileSync(
  book,
  `Chapter 1 Wards\n\n${"The outer wall runs eighteen li from east to west.\n\n".repeat(8)}Chapter 2 Markets\n\nThe eastern market takes up two wards.\n`,
);
/** CC Switch 的配置：一条可导入，其余各有跳过的原因。 */
const ccsDir = path.join(tmp, "ccs");
fs.mkdirSync(ccsDir);
{
  const db = new DatabaseSync(path.join(ccsDir, "cc-switch.db"));
  db.exec(
    "CREATE TABLE providers (id TEXT, app_type TEXT, name TEXT, settings_config TEXT, category TEXT, meta TEXT, is_current BOOLEAN, PRIMARY KEY (id, app_type))",
  );
  const insert = db.prepare("INSERT INTO providers VALUES (?,?,?,?,?,?,?)");
  const claude = JSON.stringify({
    env: {
      ANTHROPIC_BASE_URL: "http://relay.example.test/v1",
      ANTHROPIC_AUTH_TOKEN: "sk-fake-000000-AAAA",
      ANTHROPIC_MODEL: "relay-main",
    },
  });
  insert.run("c1", "claude", "Relay", claude, null, "{}", 1);
  insert.run("g1", "gemini", "Gemini", "{}", null, "{}", 0);
  insert.run("b1", "claude", "Broken", "{", null, "{}", 0);
  insert.run("n1", "claude", "No key", '{"env":{}}', null, "{}", 0);
  db.close();
}

const findings = [];
const check = (name, passed, detail = "") => {
  findings.push({ name, passed });
  console.log(
    `${passed ? "PASS" : "FAIL"}  ${name}${detail ? `  —  ${detail}` : ""}`,
  );
};

let app;
let page;
const id = (value) => page.getByTestId(value);
async function launch(language, { userData = storageRoot, env = {} } = {}) {
  app = await _electron.launch({
    executablePath: electronBinary,
    args: [
      ...mainArgs(root).filter((arg) => !arg.startsWith("--lang=")),
      `--lang=${language}`,
      `--user-data-dir=${userData}`,
    ],
    cwd: root,
    env: {
      ...cleanEnv,
      WORDHUB_MOCK: "1",
      WORDHUB_WORKSPACE_ROOT: root,
      WORDHUB_CC_SWITCH_DIR: ccsDir,
      ...env,
    },
  });
  page = await app.firstWindow();
  page.setDefaultTimeout(10_000);
  await ready();
}
async function ready() {
  await page.waitForSelector(".app");
  await page.waitForFunction(
    async () =>
      (await window.wordhub?.invoke("workspace.getSnapshot"))?.worker ===
      "ready",
    null,
    { timeout: 30_000 },
  );
}
const choose = (file) =>
  app.evaluate(({ dialog }, chosen) => {
    dialog.showOpenDialog = async () => ({
      canceled: false,
      filePaths: [chosen],
    });
  }, file);
const pageLanguage = () => page.evaluate(() => document.documentElement.lang);
const events = (type) => {
  const db = new DatabaseSync(
    path.join(projectStorage(storageRoot), "wordhub.sqlite"),
    { readOnly: true },
  );
  try {
    return db
      .prepare("SELECT payload_json FROM events WHERE type = ? ORDER BY seq")
      .all(type)
      .map((row) => JSON.parse(row.payload_json));
  } finally {
    db.close();
  }
};
const until = async (predicate, timeout = 20_000) => {
  const end = Date.now() + timeout;
  while (Date.now() < end) {
    if (await predicate()) return true;
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
  return false;
};

/** 屏幕上的文字、下拉选项、样式里写的文字，以及读屏与悬停用的属性。 */
const shownTexts = () =>
  page.evaluate(() => {
    const texts = [];
    const add = (node, kind, text) => {
      if (text?.trim())
        texts.push({ kind, text: text.trim(), at: node.className?.toString() });
    };
    for (const node of document.querySelectorAll("body *")) {
      if (node.closest("script, style, .cm-editor")) continue;
      const option = node.matches("option");
      if (!option && !node.checkVisibility({ visibilityProperty: true }))
        continue;
      for (const child of node.childNodes)
        if (child.nodeType === Node.TEXT_NODE)
          add(node, "文字", child.textContent);
      for (const name of ["aria-label", "title", "placeholder", "alt"])
        add(node, name, node.getAttribute(name));
      for (const part of ["::before", "::after"]) {
        const { content } = getComputedStyle(node, part);
        if (/^"/u.test(content)) add(node, part, content);
      }
    }
    return texts;
  });
/** 界面里允许出现的中文：语言名用自己的语言写，字形示例，mock 后台的答复。 */
const ALLOWED = /^中文$|^暮鼓三百声，坊门次第而闭。|模拟|^文枢后台进程/u;
async function scan(name, open) {
  try {
    await open?.();
    await page.waitForTimeout(350);
    const left = (await shownTexts()).filter(
      ({ text }) => untranslated(text) && !ALLOWED.test(text),
    );
    const unique = [
      ...new Set(left.map((item) => `[${item.kind}] ${item.text}`)),
    ];
    check(
      `没有剩余中文：${name}`,
      unique.length === 0,
      unique.slice(0, 6).join(" ｜ ").slice(0, 600),
    );
  } catch (error) {
    check(`没有剩余中文：${name}`, false, String(error).split("\n")[0]);
  }
}
const openAll = (selector) =>
  page.evaluate((query) => {
    for (const node of document.querySelectorAll(query)) node.open = true;
  }, selector);

const DRAFT = "蘅蕪瀟湘，黛釵";
try {
  // ── 默认语言跟随系统 ────────────────────────────────────
  await launch("en-US", { userData: path.join(tmp, "fresh") });
  check(
    "系统语言是英文时默认英文",
    (await pageLanguage()) === "en" &&
      (await id("new-project").innerText()).includes("New project"),
  );
  await scan("空状态 · 工作台");
  await scan("空状态 · 参考库", () => id("rail-references").click());
  await scan("空状态 · 图谱", () => id("rail-graph").click());
  await closeApp(app);

  // 答复放慢，好在运行途中切换语言
  await launch("zh-CN", { env: { WORDHUB_MOCK_TOKEN_RATE: "2" } });
  check(
    "系统语言是中文时默认中文",
    (await pageLanguage()) === "zh-CN" &&
      (await id("new-project").innerText()).includes("新建项目"),
  );

  // ── 旧项目：会话记录都是中文时期写下的 ──────────────────
  await choose(novel);
  await id("new-project").click();
  await id("new-project-choose-folder").click();
  await id("project-card").waitFor();
  const storage = projectStorage(storageRoot);
  seedOldSession(storage, path.basename(storage));
  await page.reload();
  await ready();
  const oldSession = () => page.locator(".session-row", { hasText: "蘅蕪" });
  await oldSession().click();
  await page.getByText("台账仍缺 2 个编号").waitFor();
  const chineseChat = await page.locator(".chat-scroll").innerText();

  // ── 设置里切换 ──────────────────────────────────────────
  const pickLanguage = async (name) => {
    await id("rail-settings").click();
    await id("settings-tab-appearance").click();
    await page.getByRole("radio", { name, exact: true }).click();
  };
  await page.locator(".session-row", { hasText: "新会话" }).click();
  const finished = events("run.finished").length;
  await id("composer-input").fill("@写手 蘅蕪");
  await id("send").click();
  await id("stop").waitFor();
  await id("composer-input").fill(DRAFT);
  await pickLanguage("English");
  check(
    "切到 English 立即生效",
    (await pageLanguage()) === "en" &&
      (await until(async () =>
        (
          await page.locator(".settings-tabs").innerText()
        ).includes("Appearance"),
      )),
  );
  await id("rail-workspace").click();
  check(
    "切换后草稿与当前会话都在",
    (await id("composer-input").inputValue()) === DRAFT &&
      (await page.locator(".session-row.active").count()) === 1 &&
      (await page.locator(".entry-user").innerText()).includes("@Writer 蘅蕪"),
  );
  check(
    "切换时正在进行的运行没有中断",
    (await id("stop").isVisible()) &&
      events("run.finished").length === finished &&
      (await until(
        () => events("run.finished").length === finished + 1,
        60_000,
      )),
  );
  await closeApp(app);

  await launch("zh-CN");
  check("重启后仍是英文", (await pageLanguage()) === "en");

  // ── 旧会话 ──────────────────────────────────────────────
  await oldSession().click();
  await page.getByText("Evidence ledger is still missing 2 IDs").waitFor();
  await openAll(".chat-scroll details");
  const chat = await page.locator(".chat-scroll").innerText();
  for (const line of [
    "@Writer 蘅蕪瀟湘",
    "Review the current chapter for consistency",
    "Writer · Write",
    "Reviewer · Verify",
    "Chapter 1 has 4,100 words, still short of the target of 5,000 words (already expanded once)",
    "a.tex:12 content runs 8pt past the text area",
    "Still missing: C1, C2",
    "Permission denied: no write scope is set, so writing is blocked",
    "The model couldn't write a draft (The model request failed).",
  ])
    check(`旧会话显示英文：${line}`, chat.includes(line));
  await scan("旧会话（全部展开）", async () => {
    await page.locator(".thread-head").first().click();
    await page.locator(".entry-user").first().hover();
  });
  await scan("项目决定", async () => {
    await id("decisions-toggle").click();
    await openAll('[data-testid="decisions-inactive"]');
    await id("decision-add").click();
  });
  await id("decisions-toggle").click();
  await scan("会话摘要", async () => {
    await id("session-summary").locator("button").first().click();
    await openAll('[data-testid="summary-inactive"]');
    await id("summary-rebuild").click();
    await page.getByText("View source").first().click();
  });
  await id("session-summary").locator("button").first().click();

  // ── 工作台右侧与弹窗 ────────────────────────────────────
  await scan("纸面", () =>
    id("chapter-select").selectOption("chapters/第一章.md"),
  );
  await id("chapter-select").selectOption("chapters/Chapter 3 Rain.md");
  check(
    "英文章节按单词数计字数",
    await until(async () =>
      (await page.locator(".panel-paper").innerText()).includes("21 words"),
    ),
  );
  await scan("编辑正文", () => id("edit-paper").click());
  await id("finish-edit").click();
  await scan("导出 Word", async () => {
    await id("export-open").click();
    await page.getByText(/fonts? installed|Couldn't load/u).waitFor();
  });
  await scan("导出纯文本", () =>
    id("export-panel").locator("select").nth(1).selectOption({ index: 2 }),
  );
  await id("export-open").click();
  await scan("大纲", () => page.getByRole("tab", { name: "Outline" }).click());
  await scan("事实", async () => {
    await page.getByRole("tab", { name: /^Facts/u }).click();
    await openAll(".fact details, details.fact");
  });
  await scan("新建项目", () => id("new-project").click());
  await page.keyboard.press("Escape");
  await scan("项目列表与管理", async () => {
    await id("project-card").click();
    await page.locator(".project-manage").first().click();
  });
  await page.keyboard.press("Escape");
  await scan("新建 Agent", async () => {
    await id("agent-new").click();
    await id("agent-form")
      .getByRole("radio", { name: /Write directly/u })
      .click();
  });
  await id("agent-form").getByRole("button", { name: "Cancel" }).click();
  await scan("@ 名单", () => id("composer-input").fill("@"));
  await id("composer-input").fill("");

  // ── 参考库 ──────────────────────────────────────────────
  await scan("空书架", () => id("rail-references").click());
  await choose(book);
  await scan("书架菜单", async () => {
    await id("ref-import").click();
    await page.locator(".book").first().hover();
    await page.locator('[data-testid^="menu-"]').first().click();
  });
  await page.keyboard.press("Escape");
  await scan("书架列表", () => id("view-list").click());
  await scan("阅读器选段与信息", async () => {
    await page.locator(".book-open").first().click();
    await id("panel-info-toggle").click();
    await page.evaluate(() => {
      const range = document.createRange();
      range.selectNodeContents(document.querySelector(".refs-text p"));
      getSelection().removeAllRanges();
      getSelection().addRange(range);
      document
        .querySelector(".refs-text")
        .dispatchEvent(new MouseEvent("mouseup", { bubbles: true }));
    });
    await id("hl-yellow").waitFor();
  });
  await scan("阅读器批注", async () => {
    await id("hl-yellow").click();
    await id("panel-annotations-toggle").click();
  });
  await choose(path.join(ccsDir, "cc-switch.db"));
  await id("rail-references").click();

  // ── 图谱 ────────────────────────────────────────────────
  await scan("图谱", async () => {
    await id("rail-graph").click();
    await id("graph-canvas").waitFor();
  });
  await scan("图谱概要", async () => {
    await id("graph-node-黛黛").click();
    await openAll('[data-testid="alias-fold"]');
  });
  await scan("图谱牵动", () => id("graph-impact-toggle").click());
  await id("impact-review").click();
  const asked = await id("composer-input").inputValue();
  check(
    "请评审核对的话是英文，且指名评审",
    asked.startsWith("@Reviewer I'm planning to change") &&
      !untranslated(asked),
    asked,
  );
  await id("composer-input").fill("");
  await id("rail-graph").click();
  await id("graph-node-黛黛").click();
  await scan("图谱认知", () =>
    page.getByRole("tab", { name: "Knowledge" }).click(),
  );
  await scan("图谱采访", async () => {
    await page.getByRole("tab", { name: "Interview" }).click();
    await id("interview-input").fill("Why?");
    await id("interview-send").click();
    await id("interview-turn").nth(1).waitFor();
  });
  await scan("图谱推演", async () => {
    await id("sim-open").click();
    for (const box of await id("sim-panel").getByRole("checkbox").all())
      await box.check();
    await id("sim-estimate").waitFor();
  });

  // ── 设置 ────────────────────────────────────────────────
  await scan("设置 · 模型与高级设置", async () => {
    await id("rail-settings").click();
    await id("settings-tab-models").click();
    await openAll('[data-testid="provider-advanced"]');
    await id("provider-add-model-btn").click();
  });
  await scan("设置 · 添加服务商", () => id("provider-add-btn").click());
  await scan("设置 · 自定义服务商", () => id("add-mode-custom").click());
  await scan("设置 · CC Switch 导入", async () => {
    await id("add-mode-ccswitch").click();
    await id("ccs-panel").getByRole("checkbox").first().click();
    await openAll('[data-testid="ccs-skipped"]');
  });
  await scan("设置 · 模型选择器", () => id("bulk-agent-model-picker").click());
  await page.keyboard.press("Escape");
  await scan("设置 · 写作", () => id("settings-tab-writing").click());
  await scan("设置 · 外观", () => id("settings-tab-appearance").click());

  // ── 英文指令，后台收到中文角色名 ────────────────────────
  await id("rail-workspace").click();
  await page.locator('button[aria-label="New session"]').click();
  const idle = () => id("stop").waitFor({ state: "detached", timeout: 60_000 });
  const send = async (text) => {
    await id("composer-input").fill(text);
    await id("send").click();
  };
  await send("@Writer 蘅蕪");
  check(
    "@Writer 指名写手，记录里的角色名是中文",
    await until(() =>
      events("chat.user_message").some(({ text }) => text === "@写手 蘅蕪"),
    ),
  );
  check(
    "这一轮由写手答复",
    await until(async () =>
      (await page.locator(".chat-scroll").innerText()).includes("Writer"),
    ),
  );
  await idle();
  const workflows = () =>
    events("workflow.started").map(({ workflow, id: name, workflowId }) =>
      String(workflow ?? name ?? workflowId),
    );
  const before = workflows().length;
  await id("request-review").click();
  check(
    "点 Review 按钮启动评审流程",
    await until(() => workflows().length === before + 1),
    JSON.stringify(events("workflow.started").at(-1)).slice(0, 200),
  );
  check(
    "按钮发出的是后台认得的中文",
    events("chat.user_message").at(-1).text === "请评审当前章节的一致性",
  );
  await idle();
  await send("Write chapter 3");
  check(
    "Write chapter 3 启动写章流程",
    await until(() => workflows().length === before + 2),
    JSON.stringify(events("workflow.started").at(-1)).slice(0, 200),
  );
  await idle();
  await scan("运行后的会话", () => openAll(".chat-scroll details"));

  // ── 学术项目 ────────────────────────────────────────────
  await choose(thesis);
  await id("new-project").click();
  await scan("新建学术项目", () =>
    id("new-project-kind").selectOption("academic"),
  );
  await id("new-project-choose-folder").click();
  await id("academic-mode-latex").waitFor();
  await scan("LaTeX 工作台与编译选项", async () => {
    await id("academic-mode-latex").click();
    await id("latex-editor").waitFor();
    await page.locator('[popovertarget="compile-options"]').click();
  });
  await page.keyboard.press("Escape");
  await scan("LaTeX 编译结果", async () => {
    await id("latex-trust-button").click();
    await id("latex-compile").click();
    await page.getByText("Install the LaTeX engine in Settings.").waitFor();
  });
  await scan("工作区与挂载", () => id("academic-sources-toggle").click());
  await id("academic-sources-toggle").click();
  await scan("学术文稿", () => id("academic-mode-manuscript").click());
  await scan("学术 Agent 表单", () => id("agent-new").click());
  await id("agent-form").getByRole("button", { name: "Cancel" }).click();
  await scan("概念图谱", () => id("rail-graph").click());

  // ── 切回中文 ────────────────────────────────────────────
  await pickLanguage("中文");
  check(
    "切回中文立即恢复",
    (await pageLanguage()) === "zh-CN" &&
      (await until(async () =>
        (await page.locator(".settings-tabs").innerText()).includes("外观"),
      )),
  );
  await id("rail-workspace").click();
  await id("project-card").click();
  await page
    .locator(".project-options button", { hasText: "Night Watch" })
    .first()
    .click();
  await oldSession().click();
  await page.getByText("台账仍缺 2 个编号").waitFor();
  check(
    "旧会话的中文与切换前逐字相同",
    (await page.locator(".chat-scroll").innerText()) === chineseChat,
  );
} catch (error) {
  check("脚本未异常", false, String(error?.stack ?? error).slice(0, 800));
} finally {
  await closeApp(app);
  await fsp.rm(tmp, { recursive: true, force: true }).catch(() => undefined);
  const failed = findings.filter((item) => !item.passed);
  console.log(`\n${findings.length - failed.length}/${findings.length} 通过`);
  process.exitCode = failed.length ? 1 : 0;
}
