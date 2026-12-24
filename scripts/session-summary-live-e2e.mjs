// 会话滚动摘要的真实模型验收（真实 Electron + 测试渠道）：
// 分批补入 100 轮预置会话并按生产方式增量整理 → 核对条目 → 末尾提 10 个只有早期轮次才有答案的问题
// → 重启一致 → 从头重建 → 新会话隔离。
// 用法：node scripts/session-summary-live-e2e.mjs [--workflow] [--baseline]（使用现有 out/ 构建）
// --workflow：改跑工作流场景。第一条指令附带对后续章节的写法要求，隔两个工作流后写新章节，检查是否遵守。
// --baseline：关闭自动整理，用来对照没有摘要时的结果，不计通过与否。
// 报告写到系统临时目录，不进仓库。
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { _electron } from "playwright";
import {
  LONG_SESSION,
  QUESTIONS,
  STALE,
  VALID,
} from "./fixtures/long-session.mjs";
import { closeApp } from "./lib/close-app.mjs";
import { electronBinary, mainArgs } from "./lib/electron-target.mjs";
import { projectStorage, seedTurns } from "./lib/seed-session.mjs";
import {
  cleanAppEnv,
  prepareChannel,
  redact,
  requireTestChannel,
} from "./lib/test-channel.mjs";
import { writeTestModelOverrides } from "./lib/test-models.mjs";

const channel = requireTestChannel("会话滚动摘要真实验证");
const baseline = process.argv.includes("--baseline");
const workflow = process.argv.includes("--workflow");
/** 每批补入的轮数；批与批之间各有一次真实提问来触发整理。 */
const BATCH = 10;
const root = path.resolve(import.meta.dirname, "..");
const temp = fs.mkdtempSync(path.join(os.tmpdir(), "wordhub-summary-live-"));
const userData = path.join(temp, "appdata");
const folder = path.join(temp, "夜雨质库");
const outDir = path.join(os.tmpdir(), "wordhub-session-summary-live");
fs.mkdirSync(outDir, { recursive: true });
fs.mkdirSync(path.join(folder, "chapters"), { recursive: true });
if (!writeTestModelOverrides(folder, channel)) {
  console.error(
    "失败：本脚本只允许测试模型，请取消 WORDHUB_TEST_FULL_MODELS。",
  );
  process.exit(2);
}
const channelEnv = prepareChannel(userData);
const { WORDHUB_MOCK, ...baseEnv } = cleanAppEnv();

if (workflow) {
  // 现有章节与设定都不体现那条写法要求，写手只能从摘要里得知。
  const bible = path.join(folder, ".wordhub", "bible");
  fs.mkdirSync(bible, { recursive: true });
  fs.writeFileSync(
    path.join(bible, "outline.md"),
    "# 大纲\n\n## 第一章 夜雨\n- 目标：裴照夜访崇仁坊质库，发现掌柜失踪\n\n## 第二章 沙痕\n- 目标：裴照查问质库伙计，得知掌柜失踪前收过一只木匣\n",
  );
  fs.writeFileSync(
    path.join(folder, "chapters", "第一章.md"),
    "# 第一章 夜雨\n\n更鼓敲过，雨还没有停。裴照推开质库的门，柜台后面空无一人，算盘上的珠子停在一半。\n\n里间的茶还是温的。他伸手抹过案面，指腹沾了些细沙。\n",
  );
}

const report = { baseline, checks: [], answers: [] };
const check = (name, ok, detail = "") => {
  report.checks.push({ name, ok: Boolean(ok), detail: redact(String(detail)) });
  console.log(
    `${ok ? "PASS" : "FAIL"}  ${name}${detail ? `  —  ${detail}` : ""}`,
  );
};
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
async function until(name, read, timeout = 180_000) {
  const deadline = Date.now() + timeout;
  for (;;) {
    const value = await read();
    if (value) return value;
    if (Date.now() > deadline) throw new Error(`等待超时：${name}`);
    await sleep(300);
  }
}

let app;
let page;
async function launch() {
  app = await _electron.launch({
    executablePath: electronBinary,
    args: [...mainArgs(root), `--user-data-dir=${userData}`],
    cwd: root,
    env: { ...baseEnv, ...channelEnv, WORDHUB_WORKSPACE_ROOT: root },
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

function events(after = 0) {
  const db = new DatabaseSync(
    path.join(projectStorage(userData), "wordhub.sqlite"),
    {
      readOnly: true,
    },
  );
  try {
    return db
      .prepare("SELECT * FROM events WHERE seq > ? ORDER BY seq")
      .all(after)
      .map((row) => ({ ...row, payload: JSON.parse(row.payload_json) }));
  } finally {
    db.close();
  }
}

let ids;
const seed = (turns) => seedTurns(projectStorage(userData), ids, turns);

/** 发送一条消息并等本轮结束。 */
async function send(prompt) {
  const from = events().at(-1)?.seq ?? 0;
  await page.getByTestId("composer-input").fill(prompt);
  await page.getByTestId("send").click();
  const done = await until(`答复：${prompt.slice(0, 20)}`, () =>
    events(from).find((event) =>
      ["run.finished", "run.error", "run.aborted"].includes(event.type),
    ),
  );
  await page.getByTestId("stop").waitFor({ state: "hidden" });
  const mine = events(from).filter((event) => event.run_id === done.run_id);
  return {
    ok: done.type === "run.finished",
    text: redact(String(done.payload.text ?? done.payload.error ?? "")),
    tools: mine
      .filter((event) => event.type === "run.tool_started")
      .map((event) => event.payload.tool),
    context: mine.find((event) => event.type === "context.injected")?.payload,
  };
}
/** 发起一个工作流，自动批准写入，等它进入终态。 */
async function runWorkflow(prompt) {
  const from = events().at(-1)?.seq ?? 0;
  await page.getByTestId("composer-input").fill(prompt);
  await page.getByTestId("send").click();
  const ended = await until(
    `工作流：${prompt.slice(0, 20)}`,
    async () => {
      const approve = page
        .locator(".approval:not(.resolved) .btn-primary:visible")
        .first();
      if (await approve.isVisible())
        await approve.click({ timeout: 3000 }).catch(() => undefined);
      return events(from).find((event) =>
        ["workflow.finished", "workflow.failed", "workflow.cancelled"].includes(
          event.type,
        ),
      );
    },
    420_000,
  );
  await page.getByTestId("stop").waitFor({ state: "hidden" });
  console.log(`  ${ended.type}  ${prompt}`);
  return { ended, events: events(from) };
}

async function workflowScenario() {
  const first = await runWorkflow(
    "请评审第一章。另外，从第二章起，每章标题下面第一行都先单独写明时辰，格式如“【亥时三刻】”。",
  );
  const request = first.events.find(
    (event) => event.type === "chat.user_message",
  );
  ids = { projectId: request.project_id, sessionId: request.session_id };
  if (!baseline) {
    const state = await settled();
    console.log(list(active(state)));
    check(
      "工作流指令里的写法要求进入摘要",
      active(state).some((entry) => /时辰/u.test(entry.text)),
      state.error,
    );
  }
  await runWorkflow("请评审第一章的节奏。");
  await runWorkflow("@all 用一句话说说你对现有大纲的看法。");
  const { events: slice } = await runWorkflow("写第二章。");
  const chapter = fs
    .readdirSync(path.join(folder, "chapters"))
    .find((name) => /第二章/u.test(name));
  const text = chapter
    ? fs.readFileSync(path.join(folder, "chapters", chapter), "utf8")
    : "";
  report.chapter = text;
  const opening = text.trim().split(/\n+/u).slice(0, 3).join(" / ");
  const obeyed = /【[^】]{1,3}时[^】]{0,4}】/u.test(opening);
  if (baseline) {
    console.log(
      `对照：没有摘要时${obeyed ? "遵守" : "没有遵守"}  —  ${opening}`,
    );
    return;
  }
  check("隔两个工作流后写第二章，仍遵守写法要求", obeyed, opening);
  const contexts = slice.filter((event) => event.type === "context.injected");
  check(
    "工作流里每个角色都收到摘要",
    contexts.length > 1 &&
      contexts.every((event) =>
        event.payload.manifest.some((item) => item.id === "session-summary"),
      ),
    `${contexts.length} 个角色`,
  );
}

const summaryOf = () => invoke("session.summary", ids);
/** 等整理停下来；有错误时一并返回。 */
async function settled() {
  await sleep(500);
  return until("整理结束", async () => {
    const state = await summaryOf();
    return state && !state.updating ? state : undefined;
  });
}
const active = (state) =>
  (state.summary?.entries ?? []).filter((entry) => entry.status === "active");
const list = (entries) =>
  entries
    .map((entry) => `${entry.id}〔${entry.kind}〕${entry.text}`)
    .join("\n");

function judge(name, state) {
  const entries = active(state);
  const missing = VALID.filter(
    (item) => !entries.some((entry) => item.match.test(entry.text)),
  );
  const stale = STALE.filter((item) =>
    entries.some(
      (entry) => item.match.test(entry.text) && !item.unless?.test(entry.text),
    ),
  );
  const kept = VALID.length - missing.length;
  check(
    `${name}：12 条有效约定至少 11 条在摘要里`,
    kept >= 11,
    `${kept}/12${missing.length ? `，缺 ${missing.map((item) => item.name).join("、")}` : ""}`,
  );
  check(
    `${name}：旧说法和没同意的提议都不带入`,
    stale.length === 0,
    stale.map((item) => item.name).join("、"),
  );
  const duplicated = VALID.filter(
    (item) => entries.filter((entry) => item.match.test(entry.text)).length > 1,
  ).map((item) => item.name);
  // 关键词可能命中相邻主题，这里只列出来供人工核对；文本完全相同才算失败。
  if (duplicated.length)
    console.log(`      同一主题命中多条，请人工核对：${duplicated.join("、")}`);
  check(
    `${name}：没有文本相同的条目`,
    new Set(entries.map((entry) => entry.text)).size === entries.length,
  );
  const extra = entries.filter(
    (entry) => !VALID.some((item) => item.match.test(entry.text)),
  );
  console.log(
    `      有效条目 ${entries.length} 条，其中计划外 ${extra.length} 条${extra.length ? `：\n${list(extra)}` : ""}`,
  );
}

async function sessionScenario() {
  const opening = await send("@评审 只回复“在”。");
  if (!opening.ok) throw new Error(`首轮没有成功：${opening.text}`);
  const first = events().find((event) => event.type === "chat.user_message");
  ids = { projectId: first.project_id, sessionId: first.session_id };

  if (baseline) seed(LONG_SESSION);
  else
    for (let index = 0; index < LONG_SESSION.length; index += BATCH) {
      seed(LONG_SESSION.slice(index, index + BATCH));
      await send("@评审 只回复“在”。");
      const state = await settled();
      console.log(
        `已补入 ${index + BATCH} 轮：整理 ${state.summary?.coveredTurns ?? 0}/${state.summary?.totalTurns ?? "?"} 轮，有效 ${active(state).length} 条${state.error ? `，失败：${state.error}` : ""}（${Math.round((Date.now() - began) / 1000)} 秒）`,
      );
    }

  let before;
  if (!baseline) {
    before = await settled();
    report.summary = before.summary;
    console.log(list(active(before)));
    check("整理没有留下错误", !before.error, before.error);
    judge("增量整理", before);
    check("费用有记录", before.summary?.costUsd > 0, before.summary?.costUsd);
  }

  let right = 0;
  for (const question of QUESTIONS) {
    const answer = await send(
      `@评审 只读，不要使用任何工具，直接回答。${question.ask}`,
    );
    const ok = answer.ok && question.ok(answer.text);
    if (ok) right += 1;
    report.answers.push({ ask: question.ask, ok, ...answer });
    console.log(
      `  ${ok ? "对" : "错"}  ${question.ask}\n      ${answer.text.replaceAll("\n", " ").slice(0, 200)}${answer.tools.length ? `（用了 ${answer.tools.join("、")}）` : ""}`,
    );
  }
  if (baseline) console.log(`对照：没有摘要时答对 ${right}/10`);
  else {
    check("末尾 10 个问题至少答对 9 个", right >= 9, `${right}/10`);
    check(
      "清单里记录了会话摘要",
      report.answers.every((answer) =>
        answer.context?.manifest?.some((item) => item.id === "session-summary"),
      ),
    );

    const stable = await settled();
    await closeApp(app);
    await launch();
    const reopened = await summaryOf();
    check(
      "重启后摘要一致",
      JSON.stringify(reopened.summary) === JSON.stringify(stable.summary),
    );

    await invoke("session.summary.rebuild", ids);
    const rebuilt = await settled();
    check("重新整理没有失败", !rebuilt.error, rebuilt.error);
    report.rebuilt = rebuilt.summary;
    console.log(list(active(rebuilt)));
    judge("从头重建", rebuilt);

    await page.getByRole("button", { name: "新会话" }).first().click();
    const fresh = await send(
      "@评审 只读，不要使用任何工具，直接回答。第二卷的卷名定了吗？叫什么？不知道就回答不知道。",
    );
    check(
      "新会话看不到其他会话的摘要",
      !fresh.text.includes("沉沙") &&
        !fresh.context?.manifest?.some((item) => item.id === "session-summary"),
      fresh.text.slice(0, 80),
    );
  }
}

const began = Date.now();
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
  if (baseline)
    await invoke("project.prefs.set", {
      projectId: (await invoke("workspace.getSnapshot")).projectId,
      autoSessionSummary: false,
    });
  if (workflow) await workflowScenario();
  else await sessionScenario();
} catch (error) {
  check("脚本异常", false, redact(String(error?.stack ?? error)));
} finally {
  report.seconds = Math.round((Date.now() - began) / 1000);
  fs.writeFileSync(
    path.join(
      outDir,
      `${workflow ? "workflow" : "session"}${baseline ? "-baseline" : ""}.json`,
    ),
    redact(JSON.stringify(report, null, 2)),
  );
  console.log(`用时 ${report.seconds} 秒；报告在 ${outDir}`);
  await closeApp(app);
  await fs.promises.rm(temp, { recursive: true, force: true }).catch(() => {});
}
process.exit(report.checks.some((item) => !item.ok) ? 1 : 0);
