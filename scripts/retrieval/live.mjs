// 使用层评测：真实 Electron + 测试渠道。语料放进一个小说项目，在新会话里直接提问，
// 看角色会不会去查、答对多少、花多少 token。用法：npm run eval:retrieval:live
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { _electron } from "playwright";
import { importReference } from "../../packages/runtime/dist/references/index.js";
import { closeApp } from "../lib/close-app.mjs";
import { electronBinary, mainArgs } from "../lib/electron-target.mjs";
import { projectStorage, seedTurns } from "../lib/seed-session.mjs";
import {
  cleanAppEnv,
  prepareChannel,
  redact,
  requireTestChannel,
} from "../lib/test-channel.mjs";
import { writeTestModelOverrides } from "../lib/test-models.mjs";
import {
  chapterFile,
  chapterRevisions,
  QUESTIONS,
  referenceBooks,
  SESSIONS,
} from "./dataset.mjs";

const channel = requireTestChannel("检索使用评测");
/** 答案原句 → 判对的写法。每个来源 4 题，词面与换说法各半。 */
const EXPECT = new Map([
  ["柜台上的算盘停在三百七十贯", /三百七十|370/u],
  ["茶盏边沿留着半枚胭脂印", /胭脂/u],
  ["裴照的横刀就断在那根房梁下", /(第六章|火场).*梁|梁.*(第六章|火场)/su],
  ["木匣里只剩半块虎符", /虎符/u],
  ["一匹绢大致折五百文", /五百文|500\s*文/u],
  ["他每次说谎都会去拨算盘上最末一颗珠子", /最末.*珠|珠.*最末/su],
  ["可以让漕运使的幕僚接过这条线", /幕僚/u],
  ["指甲缝里嵌着一点朱砂", /朱砂/u],
  ["渡口的石阶一共四十九级", /四十九|49/u],
  ["柜坊替人存钱，凭帖支取", /帖/u],
  ["质钱的利息每月收到五分", /五分/u],
  ["他听橹声就知道船上装的是米还是人", /橹声/u],
]);
const labelled = QUESTIONS.filter(({ answer }) => EXPECT.has(answer));
if (labelled.length !== EXPECT.size) throw new Error("题目与标注不一致");
/** --only=reference 只跑一个来源。 */
const only = /--only=(\w+)/u.exec(process.argv.join(" "))?.[1];
const questions = labelled.filter(({ source }) => !only || source === only);

/** 写明问的是哪里：对话里多是建议而非定稿，不说清楚角色会答“查不到”。 */
const PREFIX = {
  history: "我们以前讨论过这件事，把当时的说法找出来：",
  reference: "在参考库里找：",
};

const root = path.resolve(import.meta.dirname, "../..");
const temp = fs.mkdtempSync(path.join(os.tmpdir(), "wordhub-retrieval-live-"));
const userData = path.join(temp, "appdata");
const folder = path.join(temp, "夜雨质库");
fs.mkdirSync(path.join(folder, "chapters"), { recursive: true });
chapterRevisions.forEach((revisions, index) => {
  fs.writeFileSync(path.join(folder, chapterFile(index + 1)), revisions.at(-1));
});
for (const book of referenceBooks) {
  const file = path.join(temp, `${book.title}.txt`);
  fs.writeFileSync(file, book.body);
  await importReference(folder, file);
}
if (!writeTestModelOverrides(folder, channel)) process.exit(2);
const channelEnv = prepareChannel(userData);
const { WORDHUB_MOCK, ...baseEnv } = cleanAppEnv();

const rows = [];
let app;
try {
  app = await _electron.launch({
    executablePath: electronBinary,
    args: [...mainArgs(root), `--user-data-dir=${userData}`],
    cwd: root,
    env: { ...baseEnv, ...channelEnv, WORDHUB_WORKSPACE_ROOT: root },
  });
  const page = await app.firstWindow();
  page.setDefaultTimeout(20_000);
  await page.waitForFunction(
    async () =>
      (await window.wordhub?.invoke("workspace.getSnapshot"))?.worker ===
      "ready",
  );
  await app.evaluate(({ dialog }, chosen) => {
    dialog.showOpenDialog = async () => ({
      canceled: false,
      filePaths: [chosen],
    });
  }, folder);
  await page.getByTestId("new-project").click();
  await page.getByTestId("new-project-choose-folder").click();
  await page.getByTestId("project-card").waitFor();
  const { projectId } = await page.evaluate(() =>
    window.wordhub.invoke("workspace.getSnapshot"),
  );
  const storage = projectStorage(userData);
  for (const [title, turns] of Object.entries(SESSIONS.history))
    seedTurns(storage, { projectId, sessionId: `seed-${title}` }, turns, title);
  const events = (after) => {
    const db = new DatabaseSync(path.join(storage, "wordhub.sqlite"), {
      readOnly: true,
    });
    try {
      return db
        .prepare("SELECT * FROM events WHERE seq > ? ORDER BY seq")
        .all(after)
        .map((row) => ({ ...row, payload: JSON.parse(row.payload_json) }));
    } finally {
      db.close();
    }
  };

  /** 在新会话里问一题，避免上一题的答复变成提示。只有写手同时能读章节、对话与参考库。 */
  const askOnce = async (question) => {
    await page.locator('button[aria-label="新会话"]').click();
    const from = events(0).at(-1).seq;
    const began = Date.now();
    await page
      .getByTestId("composer-input")
      .fill(
        `@写手 只读，不要修改文件。${PREFIX[question.source] ?? ""}${question.ask}查不到就只回答“查不到”。`,
      );
    await page.getByTestId("send").click();
    let done;
    while (!done) {
      if (Date.now() - began > 90_000) {
        // 渠道偶尔挂起，停掉这一轮，按未答重问。
        await page
          .getByTestId("stop")
          .click()
          .catch(() => undefined);
        done = { type: "timeout", payload: { error: "等待答复超时" } };
        break;
      }
      await new Promise((resolve) => setTimeout(resolve, 300));
      done = events(from).find((event) =>
        ["run.finished", "run.error"].includes(event.type),
      );
    }
    await page.getByTestId("stop").waitFor({ state: "hidden" });
    const slice = events(from);
    const text = redact(String(done.payload.text ?? done.payload.error ?? ""));
    const usage = slice.filter((event) => event.type === "run.usage");
    const row = {
      source: question.source,
      ask: question.ask,
      failed: done.type !== "run.finished",
      // 开头就说查不到的，即使后文捎带提到了线索，也不算答对。
      ok:
        done.type === "run.finished" &&
        !/查不到|没有找到|找不到|未找到/u.test(text.slice(0, 40)) &&
        EXPECT.get(question.answer).test(text),
      tools: slice
        .filter((event) => event.type === "run.tool_started")
        .map(
          ({ payload }) =>
            `${payload.tool}(${payload.args?.query ?? payload.args?.path ?? ""})`,
        ),
      input: usage.reduce(
        (sum, { payload: { usage: used = {} } }) =>
          sum +
          (used.input ?? 0) +
          (used.cacheRead ?? 0) +
          (used.cacheWrite ?? 0),
        0,
      ),
      seconds: Math.round((Date.now() - began) / 1000),
      text,
    };
    return row;
  };

  for (const question of questions) {
    let row = await askOnce(question);
    // 渠道偶尔没有可用账号，与检索无关，等一会儿重问。
    for (let retry = 0; row.failed && retry < 4; retry += 1) {
      await new Promise((resolve) => setTimeout(resolve, 20_000));
      row = await askOnce(question);
    }
    rows.push(row);
    console.log(
      `${row.failed ? "未答" : row.ok ? "对" : "错"}  [${row.source}] ${row.ask}\n      ${row.seconds} 秒，输入 ${row.input} token，${row.tools.length} 次查找 ${row.tools.slice(0, 5).join("、")}\n      ${row.text.replaceAll("\n", " ").slice(0, 160)}`,
    );
  }
  for (const source of ["chapter", "history", "reference"]) {
    const list = rows.filter((row) => row.source === source);
    if (!list.length) continue;
    console.log(
      `${source}：答对 ${list.filter((row) => row.ok).length}/${list.length}，平均 ${(list.reduce((sum, row) => sum + row.tools.length, 0) / list.length).toFixed(1)} 次查找，输入合计 ${list.reduce((sum, row) => sum + row.input, 0)} token`,
    );
  }
  console.log(`合计答对 ${rows.filter((row) => row.ok).length}/${rows.length}`);
} catch (error) {
  console.error(redact(String(error?.stack ?? error)));
  process.exitCode = 1;
} finally {
  await closeApp(app);
  const out = path.join(os.tmpdir(), "wordhub-retrieval-live.json");
  fs.writeFileSync(out, redact(JSON.stringify(rows, null, 2)));
  console.log(`明细在 ${out}`);
  await fs.promises.rm(temp, { recursive: true, force: true }).catch(() => {});
}
