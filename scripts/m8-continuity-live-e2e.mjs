// 同一会话接续的真实模型验证（真实 Electron + deepseek-flash）：
// 评审给出三种改法 → 编辑只凭“第二种”改写并落盘 → 重启后仍能追问 → 新会话不带历史。
// 用法：DEEPSEEK_API_KEY=... node scripts/m8-continuity-live-e2e.mjs（使用现有 out/ 构建）
// .gitignore 放行了 artifacts/*-result.json，写在那里会被误提交，因此报告与截图写到系统临时目录。
import fs from "node:fs";
import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";
import { _electron } from "playwright";
import { closeApp } from "./lib/close-app.mjs";
import { electronBinary, mainArgs } from "./lib/electron-target.mjs";
import { writeTestModelOverrides } from "./lib/test-models.mjs";

const KEY = process.env.DEEPSEEK_API_KEY;
if (!KEY) {
  if (process.env.WORDHUB_REQUIRE_LIVE === "1") {
    console.error("失败：真实验证要求 DEEPSEEK_API_KEY。");
    process.exit(2);
  }
  console.log("跳过：未设置 DEEPSEEK_API_KEY");
  process.exit(0);
}

const STEP_TIMEOUT = 180000;
const { ELECTRON_RUN_AS_NODE, WORDHUB_MOCK, ...baseEnv } = process.env;
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "wordhub-m8-live-"));
const outDir = path.join(os.tmpdir(), "wordhub-m8-continuity-live");
const reportFile = path.join(outDir, "m8-continuity-live-result.json");
const userData = path.join(tmp, "appdata");
const folder = path.join(tmp, "写作", "夜雨质库");
const chapterFile = path.join(folder, "chapters", "第一章.md");
const bible = path.join(folder, ".wordhub", "bible");
fs.mkdirSync(outDir, { recursive: true });
fs.mkdirSync(path.dirname(chapterFile), { recursive: true });
fs.mkdirSync(bible, { recursive: true });
if (!writeTestModelOverrides(folder)) {
  console.error("失败：本脚本只允许 flash，请取消 WORDHUB_TEST_FULL_MODELS。");
  await fsp.rm(tmp, { recursive: true, force: true }).catch(() => undefined);
  process.exit(2);
}
for (const [name, text] of Object.entries({
  "outline.md":
    "## 第一章\n- 目标：裴照雨夜查访崇仁坊质库，发现掌柜失踪，结尾留下悬念\n",
  "characters.md": "# 人物\n- 裴照：长安不良人，寡言，心细。\n",
  "setting.md": "# 设定\n- 唐代长安，夜禁，坊门入夜即闭。\n",
  "style.md": "# 文风\n- 克制，短句，不用现代词。\n",
}))
  fs.writeFileSync(path.join(bible, name), text, "utf8");
const ORIGINAL = `# 第一章 夜雨

三更鼓响过，雨还没有停。裴照提着灯笼走进崇仁坊，靴底踩着积水，一路没有遇见巡夜的武侯。

质库的后门虚掩着。他侧身进去，先闻到一股潮木的气味，又闻到一丝极淡的血腥。柜台后的账架倒了半边，纸页散在地上，被漏下来的雨水泡得发软。

“胡掌柜。”他低声唤了一句，没有人应。

里间的榻上被褥齐整，茶却还是温的。裴照伸手在案面上抹过，指腹沾了些细沙。这几日长安没有起风，坊中也没有人家动土，沙子只能是有人从城外带进来的。

他蹲下身，看见地上有两行脚印，一深一浅，并排走向后院，到井边便断了。井沿的青苔缺了一块，像是被什么重物蹭过。

裴照在井边站了很久。雨落进井里，听不见回声。他终于转过身，吹熄灯笼，沿着来时的路慢慢走了回去。
`;
fs.writeFileSync(chapterFile, ORIGINAL, "utf8");

const startedAt = Date.now();
const report = {
  startedAt: new Date(startedAt).toISOString(),
  checks: [],
  turns: [],
};
const redact = (text) =>
  String(text)
    .replaceAll(KEY, "[密钥]")
    .replace(/sk-[A-Za-z0-9_-]{8,}/g, "[密钥]");
const check = (name, passed, detail = "") => {
  const item = { name, passed: Boolean(passed), detail: redact(detail) };
  report.checks.push(item);
  console.log(
    `${item.passed ? "PASS" : "FAIL"}  ${name}${item.detail ? `  —  ${item.detail}` : ""}`,
  );
  return item.passed;
};
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const readChapter = () => fs.readFileSync(chapterFile, "utf8");
const countOf = (text, word) => text.split(word).length - 1;

function events() {
  const dir = path.join(userData, "projects");
  if (!fs.existsSync(dir)) return [];
  const id = fs
    .readdirSync(dir)
    .find((n) => fs.existsSync(path.join(dir, n, "wordhub.sqlite")));
  if (!id) return [];
  const database = new DatabaseSync(path.join(dir, id, "wordhub.sqlite"), {
    readOnly: true,
  });
  try {
    return database
      .prepare("SELECT * FROM events ORDER BY seq")
      .all()
      .map((row) => ({ ...row, payload: JSON.parse(row.payload_json) }));
  } finally {
    database.close();
  }
}

let app;
let page;
async function launch() {
  app = await _electron.launch({
    executablePath: electronBinary,
    args: [...mainArgs(root), `--user-data-dir=${userData}`],
    cwd: root,
    env: { ...baseEnv, WORDHUB_WORKSPACE_ROOT: root },
  });
  page = await app.firstWindow();
  page.setDefaultTimeout(15000);
  await page
    .getByTestId("worker-status")
    .filter({ hasText: "待命" })
    .waitFor({ timeout: 30000 });
}

const panels = () => page.locator(".context-panel");
/** 发送一条消息，等运行结束；返回答复、清单文字与本轮事件里的证据。 */
async function send(label, prompt) {
  const began = Date.now();
  const lastSeq = events().at(-1)?.seq ?? 0;
  const panelsBefore = await panels().count();
  await page.getByTestId("composer-input").fill(prompt);
  await page.getByTestId("send").click();
  await page.getByTestId("stop").waitFor();
  let approvals = 0;
  while ((await page.getByTestId("stop").count()) > 0) {
    if (Date.now() - began > STEP_TIMEOUT) {
      await page
        .getByTestId("stop")
        .click()
        .catch(() => undefined);
      throw new Error(`${label}：超过 ${STEP_TIMEOUT / 1000} 秒仍未结束`);
    }
    const approve = page.locator(".approval:not(.resolved) .btn-primary");
    if ((await approve.count()) > 0) {
      const clicked = await approve
        .last()
        .click({ timeout: 3000 })
        .then(
          () => true,
          () => false,
        );
      if (clicked) approvals += 1;
    }
    await sleep(500);
  }
  await sleep(500);
  const slice = events().filter((e) => e.seq > lastSeq);
  const ofType = (type) => slice.filter((e) => e.type === type);
  const errors = [
    ...ofType("run.error"),
    ...ofType("run.aborted"),
    ...ofType("run.interrupted"),
  ].map((e) => `${e.type} ${JSON.stringify(e.payload)}`);
  errors.push(...(await page.locator(".msg-error").allInnerTexts()));
  if (ofType("run.finished").length === 0) errors.push("没有 run.finished");
  let manifest = "";
  if ((await panels().count()) > panelsBefore) {
    // 本轮第一份清单对应用户直接点名的角色。
    const panel = panels().nth(panelsBefore);
    await panel.locator("summary").click();
    await panel.locator(".context-list").waitFor();
    manifest = await panel.innerText();
  }
  const turn = {
    label,
    prompt,
    seconds: Math.round((Date.now() - began) / 1000),
    reply: redact(
      ofType("run.text_delta")
        .map((e) => String(e.payload.delta ?? e.payload.text ?? ""))
        .join(""),
    ),
    manifest: redact(manifest.replace(/\s+/g, " ").trim()),
    tools: ofType("run.tool_started").map((e) => String(e.payload.tool)),
    models: [...new Set(ofType("run.started").map((e) => e.payload.model))],
    approvals,
    errors: errors.map(redact),
    costUsd: ofType("run.usage").reduce(
      (sum, e) => sum + (e.payload.costUsd ?? 0),
      0,
    ),
  };
  report.turns.push(turn);
  console.log(
    `\n[${label}] ${turn.seconds} 秒，模型 ${JSON.stringify(turn.models)}，工具 ${turn.tools.join(",") || "无"}，审批 ${approvals}`,
  );
  return turn;
}
const carried = (turn) => {
  const match = /沿用 (\d+) 轮/.exec(turn.manifest);
  return match ? Number(match[1]) : null;
};
const checkRun = (turn) =>
  check(
    `${turn.label}：运行没有错误且全部使用 flash`,
    turn.errors.length === 0 &&
      turn.models.length > 0 &&
      turn.models.every((model) => JSON.stringify(model).includes("flash")),
    `错误 ${JSON.stringify(turn.errors)}；模型 ${JSON.stringify(turn.models)}`,
  );

function parseObjects(reply) {
  const found = new Map();
  const pattern =
    /改法\s*([123一二三])[\s*]*[｜|][\s*]*关键物件[\s*]*[：:][\s*]*[「“"《]?([\u4e00-\u9fff]{2,4})[」”"》]?[\s*]*[｜|]/g;
  for (const [, n, word] of reply.matchAll(pattern))
    found.set("一二三".includes(n) ? "一二三".indexOf(n) + 1 : Number(n), word);
  const list = [1, 2, 3].map((n) => found.get(n));
  return list.every(Boolean) && new Set(list).size === 3 ? list : null;
}

async function shot(name) {
  if (!page || page.isClosed()) return;
  const file = path.join(outDir, name);
  await page
    .screenshot({ path: file, timeout: 10000 })
    .then(() => console.log(`截图：${file}`))
    .catch(() => undefined);
}

try {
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

  // ── 1. 评审给出三种改法 ─────────────────────────────────
  const first = await send(
    "三种改法",
    "@评审 只读，不要修改文件，也不要发起质询。给第一章的结尾想三种改法，每种一行，严格按格式：改法N｜关键物件：<两到四个字的物件，三种互不相同>｜<一句说明>",
  );
  checkRun(first);
  check("三种改法：只读，章节未变", readChapter() === ORIGINAL);
  const objects = parseObjects(first.reply);
  report.objects = objects;
  check(
    "三种改法：解析出三个互不相同的关键物件",
    objects,
    objects ? objects.join("、") : `答复：${first.reply}`,
  );
  if (!objects) throw new Error("没有可用的关键物件，后续步骤无法验证");
  const target = objects[1];

  // ── 2. 编辑只凭“第二种”改写（提示词不含物件名）──────────────
  const second = await send(
    "按第二种改写",
    "@编辑 按第二种改法改写第一章的最后一段并写入文件，正文里必须出现那个关键物件的原名。",
  );
  const after = readChapter();
  report.ending = redact(
    after
      .trim()
      .split(/\n\s*\n/)
      .at(-1),
  );
  checkRun(second);
  check(
    "按第二种改写：第一章内容有变化",
    after !== ORIGINAL,
    `新结尾：${report.ending}`,
  );
  // 原文本来就有的词，改为比较出现次数是否增加。
  const added = (word) => countOf(after, word) > countOf(ORIGINAL, word);
  const counts = objects
    .map((w) => `${w} ${countOf(ORIGINAL, w)}→${countOf(after, w)}`)
    .join("，");
  check("按第二种改写：正文出现第二种的物件", added(target), counts);
  check(
    "按第二种改写：没有混入第一、第三种的物件",
    !added(objects[0]) && !added(objects[2]),
    counts,
  );
  check(
    "按第二种改写：清单显示沿用 1 轮",
    carried(second) === 1,
    second.manifest,
  );
  if (report.checks.some((c) => !c.passed)) await shot("rewrite.png");

  // ── 3. 重启后回到原会话追问 ─────────────────────────────
  await closeApp(app);
  await launch();
  await page.locator(".session-row").first().waitFor();
  // 应用可能停在别的会话，逐个查找含有首条提问的那个。
  const original = page.locator(".chat").filter({ hasText: "想三种改法" });
  const rows = page.locator(".session-row");
  for (let i = 0; i < (await rows.count()); i += 1) {
    await rows.nth(i).click();
    const found = await original.waitFor({ timeout: 4000 }).then(
      () => true,
      () => false,
    );
    if (found) break;
  }
  await original.waitFor();
  await panels().nth(1).waitFor();
  const third = await send(
    "重启后追问",
    "@评审 只读。刚才第二种改法的关键物件是什么？只回答物件名。",
  );
  checkRun(third);
  check(
    "重启后追问：答复含第二种的物件",
    third.reply.includes(target),
    `期望 ${target}；答复：${third.reply.slice(0, 200)}`,
  );
  check(
    "重启后追问：清单显示沿用至少 2 轮",
    (carried(third) ?? 0) >= 2,
    third.manifest,
  );

  // ── 4. 新会话不带历史 ───────────────────────────────────
  const rowCount = await rows.count();
  await page.locator('button[aria-label="新会话"]').click();
  await rows.nth(rowCount).waitFor();
  await panels().first().waitFor({ state: "detached" });
  const fresh = await send(
    "新会话",
    "@评审 只读，不要查阅任何文件。用一句话说明什么是顶针修辞。",
  );
  checkRun(fresh);
  check(
    "新会话：清单存在且没有沿用轮数",
    fresh.manifest.includes("本轮指令") && !fresh.manifest.includes("沿用"),
    fresh.manifest,
  );
} catch (error) {
  check("流程中断", false, String(error?.stack ?? error).slice(0, 800));
  await shot("failure.png");
} finally {
  await closeApp(app);
}

const failed = report.checks.filter((c) => !c.passed);
report.seconds = Math.round((Date.now() - startedAt) / 1000);
report.costUsd = report.turns.reduce((sum, t) => sum + t.costUsd, 0);
fs.writeFileSync(reportFile, redact(JSON.stringify(report, null, 2)), "utf8");
console.log(
  `\n${report.checks.length - failed.length}/${report.checks.length} 项通过，${report.seconds} 秒，约 $${report.costUsd.toFixed(4)}\n报告：${reportFile}`,
);
// Node 24 的 rmSync 删除中文路径会静默崩溃，只用异步 rm。
await fsp
  .rm(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 })
  .catch((error) => console.error(`临时目录未清理：${error.message}`));
process.exit(failed.length ? 1 : 0);
