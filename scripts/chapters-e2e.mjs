// 纸面绑定项目文件的端到端检查：章节列表、编辑保存、冲突保护、外部编辑自动刷新、增删章节。
// 用法：npm run build:desktop && node scripts/chapters-e2e.mjs
// 说明：mock 后台（不调用模型），存储根目录与项目目录都放在临时目录；系统文件夹对话框被替换为固定路径。
import fs from "node:fs";
import fsp from "node:fs/promises";
import { electronBinary, mainArgs } from "./lib/electron-target.mjs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { _electron } from "playwright";
import { closeApp } from "./lib/close-app.mjs";

const cleanEnv = () => {
  const {
    ELECTRON_RUN_AS_NODE,
    DEEPSEEK_API_KEY: _ambientKey,
    ...rest
  } = process.env;
  return rest;
};
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "wordhub-chapters-e2e-"));
const storageRoot = path.join(tmp, "appdata");
const folder = path.join(tmp, "写作", "长安夜");
const chapterDir = path.join(folder, "chapters");
fs.mkdirSync(chapterDir, { recursive: true });

const write = (name, text, secondsAgo = 0) => {
  const file = path.join(chapterDir, name);
  fs.writeFileSync(file, text, "utf8");
  const when = new Date(Date.now() - secondsAgo * 1000);
  fs.utimesSync(file, when, when);
  return file;
};
write("第一章.md", "# 第一章 暮鼓\n\n暮鼓三百声，长安闭坊。", 300);
write("02-残月.markdown", "# 残月\n\n残月悬在天边。", 200);
write("第十章.md", "# 第十章 归来\n\n他终于回到崇仁坊。", 100);
write("序章.txt", "这是没有章号的旧稿。", 400);
write(".第八章.md", "这是隐藏文件。", 0);

const findings = [];
const check = (name, passed, detail = "") => {
  findings.push({ name, passed, detail });
  console.log(
    `${passed ? "PASS" : "FAIL"}  ${name}${detail ? `  —  ${detail}` : ""}`,
  );
  return passed;
};

let app;
try {
  app = await _electron.launch({
    executablePath: electronBinary,
    args: [...mainArgs(root), `--user-data-dir=${storageRoot}`],
    cwd: root,
    env: {
      ...cleanEnv(),
      WORDHUB_MOCK: "1",
      WORDHUB_WORKSPACE_ROOT: root,
    },
  });
  const page = await app.firstWindow();
  await page.waitForSelector(".app");
  await page.waitForFunction(
    () =>
      document
        .querySelector('[data-testid="worker-status"]')
        ?.textContent?.includes("待命"),
    null,
    { timeout: 15000 },
  );
  await app.evaluate(({ dialog }, chosen) => {
    dialog.showOpenDialog = async () => ({
      canceled: false,
      filePaths: [chosen],
    });
  }, folder);
  await page.getByTestId("new-project").click();
  await page.getByTestId("new-project-choose-folder").click();
  await page.waitForSelector('[data-testid="project-card"]', { timeout: 8000 });

  const sheet = page.locator('[data-testid="paper-sheet"]');
  const chapterSelect = page.getByTestId("chapter-select");
  const sheetHas = async (text, timeout = 6000) => {
    try {
      await page.waitForFunction(
        (wanted) =>
          document
            .querySelector('[data-testid="paper-sheet"]')
            ?.textContent?.includes(wanted),
        text,
        { timeout },
      );
      return true;
    } catch {
      return false;
    }
  };
  const sheetGone = async (text, timeout = 6000) => {
    try {
      await page.waitForFunction(
        (wanted) =>
          !document
            .querySelector('[data-testid="paper-sheet"]')
            ?.textContent?.includes(wanted),
        text,
        { timeout },
      );
      return true;
    } catch {
      return false;
    }
  };

  check(
    "打开项目后，纸面显示磁盘上最近修改的章节",
    await sheetHas("他终于回到崇仁坊"),
    await sheet.innerText(),
  );
  const options = await chapterSelect.locator("option").allInnerTexts();
  check(
    "章名混合中文与数字时仍按章号排序，序章在最后且跳过隐藏文件",
    JSON.stringify(options) ===
      JSON.stringify(["第一章", "02-残月", "第十章", "序章"]),
    options.join(" | "),
  );

  await page.getByRole("button", { name: "下一章", exact: true }).click();
  check("通过下一章打开无章号的 TXT 旧稿", await sheetHas("没有章号的旧稿"));

  await page.getByTestId("composer-input").fill("@评审 简要说明第 两 回的节奏");
  await page.getByTestId("send").click();
  check(
    "聊天里的第 两 回打开实际的旧 Markdown 文件，纸面显示章号和章名",
    (await sheetHas("残月悬在天边")) &&
      (await chapterSelect.inputValue()) === "chapters/02-残月.markdown" &&
      (await sheet.locator(".chapter-no").textContent()) === "第2章" &&
      (await sheet
        .getByRole("heading", { name: "残月", exact: true })
        .count()) === 1,
  );
  await page.getByTestId("send").waitFor({ timeout: 8000 });

  await chapterSelect.selectOption("chapters/第一章.md");
  check("切换到第一章，显示第一章正文", await sheetHas("暮鼓三百声"));
  check("切换章节后不再显示其他章节", await sheetGone("回到崇仁坊"));

  await page.click('[data-testid="edit-paper"]');
  const editor = page.locator(
    '[data-testid="paper-sheet"] .paper-editor-content',
  );
  await page.waitForSelector(
    '[data-testid="paper-sheet"] .paper-editor-content[contenteditable="true"]',
    { timeout: 3000 },
  );
  await editor.fill("暮鼓三百声，长安闭坊。\n\n作者直接改过这一段。");
  await page
    .waitForFunction(
      () =>
        document.querySelector(".save-state")?.textContent?.includes("保存"),
      null,
      { timeout: 2000 },
    )
    .catch(() => undefined);
  const editedFile = path.join(chapterDir, "第一章.md");
  const editDeadline = Date.now() + 8000;
  while (Date.now() < editDeadline) {
    if (fs.readFileSync(editedFile, "utf8").includes("作者直接改过这一段"))
      break;
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
  check(
    "进入编辑模式并自动保存",
    await page
      .waitForFunction(
        () =>
          document
            .querySelector(".save-state")
            ?.textContent?.includes("已保存"),
        null,
        { timeout: 8000 },
      )
      .then(
        () =>
          fs.readFileSync(editedFile, "utf8").includes("作者直接改过这一段"),
        () => false,
      ),
  );
  await page.click('[data-testid="finish-edit"]');

  await page.click('[data-testid="edit-paper"]');
  await editor.fill("我的本地版本。");
  fs.writeFileSync(
    path.join(chapterDir, "第一章.md"),
    "# 第一章 暮鼓\n\n外部版本先写入。",
    "utf8",
  );
  check(
    "编辑期间外部修改出现冲突提示",
    await page
      .waitForSelector('[data-testid="paper-conflict"]', { timeout: 8000 })
      .then(
        () => true,
        () => false,
      ),
  );
  await page.getByRole("button", { name: "载入新版本" }).click();
  await page.click('[data-testid="finish-edit"]');

  fs.writeFileSync(
    path.join(chapterDir, "第一章.md"),
    "# 第一章 暮鼓\n\n暮鼓三百声，长安闭坊。\n\n我在外面的编辑器里加了一段。",
    "utf8",
  );
  check(
    "在外部编辑器改稿后，纸面自动刷新",
    await sheetHas("我在外面的编辑器里加了一段", 8000),
  );

  write("第三章.md", "# 第三章 更鼓\n\n更鼓一声。", 0);
  const grew = await page
    .waitForFunction(
      () =>
        [...document.querySelectorAll('[data-testid="chapter-select"] option')]
          .map((o) => o.textContent)
          .includes("第三章"),
      null,
      { timeout: 8000 },
    )
    .then(
      () => true,
      () => false,
    );
  check("外部新增章节后，章节列表自动出现新章", grew);

  fs.unlinkSync(path.join(chapterDir, "第一章.md")); // 注意：Node 24 的 fs.rmSync 删除中文路径文件会直接崩溃，这里用 unlinkSync

  check(
    "正在查看的章节被删除后，纸面回退到最近修改的第三章",
    (await sheetHas("更鼓一声", 8000)) &&
      (await chapterSelect.inputValue()) === "chapters/第三章.md",
  );

  check(
    "纸面默认回到只读模式",
    (await page.locator('[data-testid="edit-paper"]').count()) === 1,
  );

  await fsp.rm(chapterDir, { recursive: true, force: true });
  fs.mkdirSync(chapterDir);
  check(
    "章节全部删除后显示空状态",
    (await sheetHas("等待第一章", 8000)) &&
      (await sheet.getByRole("heading", { name: "等待第一章" }).isVisible()) &&
      (await chapterSelect.count()) === 0,
    await sheet.innerText(),
  );
} finally {
  await closeApp(app);
  const failed = findings.filter((f) => !f.passed);
  fs.mkdirSync(path.join(root, "artifacts"), { recursive: true });
  fs.writeFileSync(
    path.join(root, "artifacts", "chapters-e2e-result.json"),
    JSON.stringify({ ok: failed.length === 0, findings }, null, 2),
  );
  console.log(`\n${findings.length - failed.length}/${findings.length} 通过`);
  await fsp.rm(tmp, { recursive: true, force: true });
  if (failed.length) process.exitCode = 1;
}
