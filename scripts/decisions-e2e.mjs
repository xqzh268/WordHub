// 项目决定的 Electron 回归：本地假服务商 + 32K 小窗口模型。
// 从自己的消息记下 → 新会话也带入 → 修改、撤回、恢复 → 从会话摘要升级后不重复带入
// → 太多时先省较旧的决定 → 重启一致 → 其他项目看不到。
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { _electron } from "playwright";
import { closeApp } from "./lib/close-app.mjs";
import { electronBinary, mainArgs } from "./lib/electron-target.mjs";
import { startFakeRelay } from "./lib/fake-relay.mjs";
import { projectStorage, seedTurns } from "./lib/seed-session.mjs";
import { cleanAppEnv } from "./lib/test-channel.mjs";

const root = path.resolve(import.meta.dirname, "..");
const temp = fs.mkdtempSync(path.join(os.tmpdir(), "wordhub-decisions-"));
const userData = path.join(temp, "appdata");
const folders = ["长安夜", "另一部"].map((name) => path.join(temp, name));
for (const folder of folders) fs.mkdirSync(folder, { recursive: true });

let failed = 0;
const check = (name, ok, detail = "") => {
  if (!ok) failed += 1;
  console.log(
    `${ok ? "PASS" : "FAIL"}  ${name}${!ok && detail ? `  —  ${detail}` : ""}`,
  );
};

const PINNED = "以后正文和对话都不要用感叹号。";
const EDITED = "正文与对话一律不用感叹号";
const FROM_SUMMARY = "每章写到五千字左右";
const isSummary = (text) => /quote/u.test(text) && /progress/u.test(text);
const relay = await startFakeRelay((text) =>
  isSummary(text)
    ? JSON.stringify({
        add: [
          {
            kind: "constraint",
            text: FROM_SUMMARY,
            quote: "每章写到五千字左右",
            turn: 2,
          },
        ],
        close: [],
        progress: "正在写第一章。",
      })
    : "知道了。",
);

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
const openProject = async (folder) => {
  await app.evaluate(({ dialog }, chosen) => {
    dialog.showOpenDialog = async () => ({
      canceled: false,
      filePaths: [chosen],
    });
  }, folder);
  await page.getByTestId("new-project").click();
  await page.getByTestId("new-project-choose-folder").click();
  await page
    .getByTestId("project-card")
    .filter({ hasText: path.basename(folder) })
    .waitFor();
};
/** 发送一条消息，返回发给角色（不是整理摘要）的请求全文。 */
async function send(prompt) {
  const from = relay.requests.length;
  const replies = await page.getByText("知道了。").count();
  await page.getByTestId("composer-input").fill(prompt);
  await page.getByTestId("send").click();
  await page.waitForFunction(
    (count) => document.body.innerText.split("知道了。").length - 1 > count,
    replies,
  );
  await page.getByTestId("stop").waitFor({ state: "detached" });
  return relay.requests.slice(from).find((text) => !isSummary(text)) ?? "";
}
/** 等上一个会话的答复从页面消失；否则慢机器上 send 会把旧答复数进去，一直等不到新的。 */
const switched = () =>
  page.waitForFunction(() => !document.body.innerText.includes("知道了。"));
const newSession = async () => {
  await page.locator('button[aria-label="新会话"]').click();
  await switched();
};
const countOf = (text, part) => text.split(part).length - 1;
const row = (id, status = "active") =>
  page.locator(`[data-testid="decision-${id}"][data-status="${status}"]`);

try {
  await launch();
  await invoke("settings.addProvider", {
    custom: {
      id: "small-gw",
      label: "小窗口",
      baseUrl: relay.baseUrl,
      api: "anthropic-messages",
      models: [{ id: "small", contextWindow: 32_000, maxOutputTokens: 8192 }],
    },
  });
  await invoke("settings.setCredential", {
    provider: "small-gw",
    secret: "sk-fake-decisions",
  });
  await openProject(folders[0]);
  // 角色的模型按项目保存，每个项目都要设一次
  const setSmallModel = async () => {
    for (const agentId of ["planner", "observer"])
      await invoke("settings.setAgentModel", {
        agentId,
        model: { provider: "small-gw", id: "small", reasoning: "off" },
      });
  };
  await setSmallModel();
  const { projectId } = await invoke("workspace.getSnapshot");
  const toggle = () => page.getByTestId("decisions-toggle");

  // ── 从自己的消息记下 ────────────────────────────────────
  await send(`@纲领 ${PINNED}`);
  check("还没有决定时不显示", (await toggle().count()) === 0);
  await page.locator(".entry-user").last().hover();
  await page.getByTestId("message-pin").last().click();
  check(
    "默认文字去掉了开头的 @角色",
    (await page.getByTestId("decision-text").inputValue()) === PINNED,
  );
  await page.getByTestId("decision-save").click();
  await page.getByText(/项目决定 · 1 条/u).waitFor();
  const { sessions } = await invoke("session.list", { projectId });
  const first = { projectId, sessionId: sessions[0].id };

  await newSession();
  const carried = await send("@纲领 新会话的第一句。");
  check(
    "新会话也带入，并写明是作者确认的",
    carried.includes(PINNED) && /D1/u.test(carried) && /确认/u.test(carried),
  );
  check(
    "上下文清单列出项目决定",
    (await page.locator(".context-panel").last().innerText()).includes(
      "含项目决定",
    ),
  );

  // ── 修改、查看出处、撤回、恢复 ───────────────────────────
  await toggle().click();
  await page.getByTestId("decision-source-D1").click();
  await page.locator(".summary-source", { hasText: PINNED }).waitFor();
  check("可以查看别的会话里的出处原文", true);
  for (const theme of ["light", "dark"]) {
    await page.evaluate((value) => {
      document.documentElement.dataset.theme = value;
    }, theme);
    check(
      `决定面板在 ${theme} 主题下不横向溢出，输入框可见`,
      (await page
        .locator(".chat")
        .evaluate((el) => el.scrollWidth <= el.clientWidth + 1)) &&
        (await page.getByTestId("composer-input").isVisible()),
    );
    if (process.env.WORDHUB_SHOTS)
      await page.screenshot({
        path: path.join(process.env.WORDHUB_SHOTS, `decisions-${theme}.png`),
      });
  }
  await page.getByTestId("decision-edit-D1").click();
  await page.getByTestId("decision-text").fill(EDITED);
  await page.getByTestId("decision-save").click();
  await row("D1").filter({ hasText: EDITED }).waitFor();
  const edited = await send("@纲领 继续。");
  check(
    "修改后只带新的说法",
    edited.includes(EDITED) && !edited.includes(PINNED),
  );
  await page.getByTestId("decision-retire-D1").click();
  await row("D1", "retired").waitFor({ state: "attached" });
  check("撤回后不再带入", !(await send("@纲领 继续二。")).includes(EDITED));
  await page.locator('[data-testid="decisions-inactive"] > summary').click();
  await page.getByTestId("decision-restore-D1").click();
  await row("D1").waitFor();
  check("恢复后重新带入", (await send("@纲领 继续三。")).includes(EDITED));

  // ── 从会话摘要升级 ──────────────────────────────────────
  const storage = projectStorage(userData);
  const other = { projectId, sessionId: "seed-old" };
  seedTurns(
    storage,
    other,
    [
      ["先聊聊开头。", "好的。"],
      ["每章写到五千字左右。", "好的。"],
      ...Array.from({ length: 9 }, (_, index) => [
        `第 ${index + 1} 个小问题：这句顺不顺？`,
        "读起来通顺，不用改。".repeat(30),
      ]),
    ],
    "旧会话",
  );
  await page.reload();
  await page.locator(".session-row", { hasText: "旧会话" }).click();
  await switched();
  await send("@纲领 继续四。");
  await page.getByText(/会话摘要 · 已整理 \d+ 轮 · 1 条/u).waitFor();
  const { summary } = await invoke("session.summary", other);
  const [entry] = summary.entries;
  check(
    "升级前由会话摘要带入一次",
    countOf(await send("@纲领 继续五。"), FROM_SUMMARY) >= 1,
  );
  await page.getByTestId("summary-toggle").click();
  await page.getByTestId(`summary-promote-${entry.id}`).click();
  await page.getByText("已是项目决定 D2").waitFor();
  const promoted = await send("@纲领 继续六。");
  const memory = (text) => ({
    decisions:
      /memory:project-decisions】(.*?)(?=【(?:memory|recent|outline|bible|document):|$)/su.exec(
        text,
      )?.[1],
    summary: /memory:session-summary】(.*?)(?=【(?:memory|recent):|$)/su.exec(
      text,
    )?.[1],
  });
  check(
    "升级后由项目决定带入，会话摘要不再重复",
    memory(promoted).decisions?.includes(FROM_SUMMARY) &&
      !memory(promoted).summary?.includes(FROM_SUMMARY),
  );
  await toggle().click();
  await page.getByTestId("decision-retire-D2").click();
  await row("D2", "retired").waitFor({ state: "attached" });
  const withdrawn = memory(await send("@纲领 继续七。"));
  check(
    "撤回后两处都不带入",
    !withdrawn.decisions?.includes(FROM_SUMMARY) &&
      !withdrawn.summary?.includes(FROM_SUMMARY),
  );

  // ── 太多时的取舍 ────────────────────────────────────────
  for (let index = 1; index <= 40; index += 1)
    await invoke("decision.add", {
      ...first,
      kind: "decision",
      text: `第 ${index} 号剧情决定：${"更鼓三声坊门已闭".repeat(20)}${index}。`,
    });
  const long = `@纲领 ${"请记住这段长文。".repeat(400)}结尾标记。`;
  const crowded = await send(long);
  const kept = {
    本轮指令完整:
      crowded.includes("请记住这段长文。".repeat(400)) &&
      crowded.includes("结尾标记"),
    约定保留: crowded.includes(EDITED),
    较新的决定优先:
      crowded.includes("第 40 号剧情决定") &&
      !crowded.includes("第 1 号剧情决定"),
    写明省略条数: /\d+ 条/u.test(memory(crowded).decisions ?? ""),
  };
  check(
    "小窗口下本轮指令完整，约定保留，较新的决定优先，并写明省略条数",
    Object.values(kept).every(Boolean),
    `${JSON.stringify(kept)} 请求 ${crowded.length} 字符`,
  );
  check(
    "清单写明多少条未带入",
    /条未带入/u.test(
      await (async () => {
        const panel = page.locator(".context-panel").last();
        await panel.locator("summary").click();
        return panel.innerText();
      })(),
    ),
  );

  // ── 重启与隔离 ─────────────────────────────────────────
  const before = await invoke("decision.list", { projectId });
  await closeApp(app);
  await launch();
  await page.getByText(/项目决定 · 41 条/u).waitFor();
  check(
    "重启后一致",
    JSON.stringify(await invoke("decision.list", { projectId })) ===
      JSON.stringify(before),
  );
  await openProject(folders[1]);
  await setSmallModel();
  await page.getByText(/项目决定 · /u).waitFor({ state: "detached" });
  await switched();
  check("其他项目看不到", !(await send("@纲领 另一个项目。")).includes(EDITED));
} catch (error) {
  check("脚本异常", false, String(error?.stack ?? error));
  if (process.env.WORDHUB_SHOTS)
    await page
      ?.screenshot({
        path: path.join(process.env.WORDHUB_SHOTS, "decisions-error.png"),
      })
      .catch(() => {});
} finally {
  await closeApp(app);
  relay.close();
  await fs.promises.rm(temp, { recursive: true, force: true }).catch(() => {});
}
process.exit(failed ? 1 : 0);
