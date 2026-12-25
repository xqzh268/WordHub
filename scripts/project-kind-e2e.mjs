// 通过真实 Electron 界面创建和打开小说与学术项目，验证多 Agent 学术三栏工作台、
// 场景配置持久化、受控文稿目录（manuscript/）写入隔离、LaTeX 切换、以及小说/旧项目兼容。
// 只替换系统文件夹对话框，后台使用 mock 模式。
import assert from "node:assert/strict";
import {
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { _electron } from "playwright";
import { closeApp } from "./lib/close-app.mjs";
import { electronBinary, mainArgs } from "./lib/electron-target.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const temp = await mkdtemp(path.join(os.tmpdir(), "wordhub-project-kind-"));
const storageRoot = path.join(temp, "appdata");
const novel = path.join(temp, "new-novel");
const academic = path.join(temp, "new-academic");
const legacy = path.join(temp, "legacy-novel");
const legacyId = "project_legacy";
const legacyText = "旧项目的正文可以继续阅读和编辑。";
const descriptorPath = (folder) =>
  path.join(folder, ".wordhub", "project.json");
const academicConfigPath = (folder) =>
  path.join(folder, ".wordhub", "academic.json");

const {
  ELECTRON_RUN_AS_NODE,
  DEEPSEEK_API_KEY: _ambientKey,
  WORDHUB_DEEPSEEK_API_KEY: _appKey,
  WORDHUB_DEMO: _demo,
  ...env
} = process.env;

async function pollUntil(check, label, timeoutMs = 15000) {
  const deadline = Date.now() + timeoutMs;
  let lastError;
  while (Date.now() < deadline) {
    try {
      const value = await check();
      if (value) return value;
    } catch (error) {
      lastError = error;
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error(
    `等待超时（${timeoutMs}ms）：${label}${lastError ? `（${lastError}）` : ""}`,
  );
}

let app;
async function launch() {
  app = await _electron.launch({
    executablePath: electronBinary,
    args: [...mainArgs(root), `--user-data-dir=${storageRoot}`],
    cwd: root,
    env: { ...env, WORDHUB_MOCK: "1", WORDHUB_WORKSPACE_ROOT: root },
  });
  const page = await app.firstWindow({ timeout: 15000 });
  page.setDefaultTimeout(15000);
  await pollUntil(
    () =>
      page.evaluate(async () => {
        const snap = await window.wordhub?.invoke(
          "workspace.getSnapshot",
          undefined,
        );
        return snap?.worker === "ready";
      }),
    "worker ready",
  );
  return page;
}

async function restart() {
  await closeApp(app);
  app = undefined;
  return launch();
}

async function stubFolderDialog(folder) {
  await app.evaluate(({ dialog }, selected) => {
    dialog.showOpenDialog = async () => ({
      canceled: false,
      filePaths: [selected],
    });
  }, folder);
}

async function expectProject(page, folder, kind) {
  // 路径不常驻显示，在项目名的悬停提示里
  await page
    .locator(`[data-testid="project-card"][title*="${path.basename(folder)}"]`)
    .waitFor();
  const snapshot = await page.evaluate(() =>
    window.wordhub.invoke("workspace.getSnapshot", undefined),
  );
  assert.equal(snapshot.linkedFolder, folder);
  assert.equal(snapshot.projectKind, kind);
  assert.ok(snapshot.projectId, "项目快照应有 ID");
  assert.ok(snapshot.activeSessionId, "项目快照应有会话 ID");
  return snapshot.projectId;
}

async function createProject(page, folder, kind) {
  await stubFolderDialog(folder);
  await page.getByTestId("new-project").click();
  const dialog = page.getByTestId("new-project-dialog");
  const select = dialog.getByTestId("new-project-kind");
  assert.equal(await select.inputValue(), "novel", "新建时默认选择小说");
  await select.selectOption(kind);
  await dialog.getByTestId("new-project-choose-folder").click();
  const id = await expectProject(page, folder, kind);
  const descriptor = JSON.parse(await readFile(descriptorPath(folder), "utf8"));
  assert.equal(descriptor.kind, kind);
  assert.equal(descriptor.projectId, id);
  return id;
}

async function expectAcademicWorkspace(page) {
  const workspace = page.getByTestId("academic-workspace");
  await workspace.waitFor();
  await workspace.getByTestId("composer-input").waitFor();
  await workspace.getByTestId("academic-scenario-select").waitFor();
  await workspace.getByTestId("academic-mode-manuscript").waitFor();
  await workspace.getByTestId("academic-mode-latex").waitFor();
  for (const agentId of [
    "planner",
    "researcher",
    "writer",
    "editor",
    "reviewer",
    "observer",
  ]) {
    await workspace.getByTestId(`agent-${agentId}`).waitFor();
  }
  assert.match(
    await workspace.getByTestId("agent-researcher").innerText(),
    /调研/u,
  );
  assert.match(
    await workspace.getByTestId("agent-observer").innerText(),
    /记录员/u,
  );
  await page.getByTestId("rail-references").waitFor();
  await page.getByTestId("rail-graph").waitFor();
}

async function expectNovelWorkspace(page) {
  await page.getByTestId("paper-sheet").waitFor();
  await page.getByTestId("composer-input").waitFor();
  assert.equal(await page.getByTestId("academic-workspace").count(), 0);
  assert.equal(await page.getByTestId("agent-researcher").count(), 0);
  assert.match(await page.getByTestId("agent-observer").innerText(), /史官/u);
}

try {
  await Promise.all([
    mkdir(novel),
    mkdir(academic),
    mkdir(path.dirname(descriptorPath(legacy)), { recursive: true }),
    mkdir(path.join(legacy, "chapters"), { recursive: true }),
  ]);
  await writeFile(
    descriptorPath(legacy),
    JSON.stringify({
      schemaVersion: 1,
      projectId: legacyId,
      linkedFolder: legacy,
      storage: "appData/WordHub/projects",
    }),
    "utf8",
  );
  await writeFile(
    path.join(legacy, "chapters", "第一章.md"),
    `# 第一章\n\n${legacyText}\n`,
    "utf8",
  );

  let page = await launch();
  const novelId = await createProject(page, novel, "novel");
  await expectNovelWorkspace(page);
  console.log("PASS  界面新建小说，project.json 持久化 novel");

  const academicId = await createProject(page, academic, "academic");
  assert.notEqual(academicId, novelId);
  await expectAcademicWorkspace(page);
  await page.getByTestId("paper-sheet").waitFor();
  assert.equal(
    await page.getByTestId("academic-scenario-select").inputValue(),
    "thesis",
  );
  assert.match(
    await page.getByTestId("academic-manuscript-dir").innerText(),
    /manuscript\//u,
  );
  console.log("PASS  界面新建学术项目，打开多 Agent 三栏工作台与六角色");

  // 切换场景并确认写入 .wordhub/academic.json
  await page.getByTestId("academic-scenario-select").selectOption("patent");
  await pollUntil(
    () =>
      page.evaluate(
        async (id) =>
          (await window.wordhub.invoke("academic.getConfig", { projectId: id }))
            ?.scenario === "patent",
        academicId,
      ),
    "academic scenario persisted",
  );
  const persistedConfig = JSON.parse(
    await readFile(academicConfigPath(academic), "utf8"),
  );
  assert.equal(persistedConfig.scenario, "patent");
  assert.equal(persistedConfig.manuscriptDir, "manuscript");
  console.log("PASS  学术场景切换已持久化到 .wordhub/academic.json");

  // 切换右侧模式：文稿 <-> LaTeX
  await page.getByTestId("academic-mode-latex").click();
  await page.getByTestId("latex-tree").click();
  await page.getByRole("complementary", { name: "LaTeX 文件树" }).waitFor();
  await page.getByTestId("latex-compile").waitFor();
  await page.getByTestId("academic-mode-manuscript").click();
  await page.getByTestId("paper-sheet").waitFor();
  console.log("PASS  学术右栏可在文稿与 LaTeX 模式间自由切换");

  // 参考库与概念图谱对学术项目开放
  await page.getByTestId("rail-references").click();
  await page.getByTestId("references").waitFor();
  await page.getByTestId("rail-graph").click();
  await page
    .getByTestId("graph")
    .getByRole("heading", { name: "概念图谱" })
    .waitFor();
  await page.getByTestId("rail-workspace").click();
  await expectAcademicWorkspace(page);
  console.log("PASS  学术项目可正常访问参考库与概念图谱");

  // 发起 mock 学术协作写入：确认写入 manuscript/ 且不创建 chapters/
  await page.getByTestId("composer-input").fill("起草第一章绪论");
  await page.getByTestId("send").click();
  await pollUntil(
    () =>
      page.evaluate(async (id) => {
        const list = await window.wordhub.invoke("chapter.list", {
          projectId: id,
        });
        return list.chapters.length > 0;
      }, academicId),
    "academic manuscript written",
  );
  const manuscriptFiles = await readdir(path.join(academic, "manuscript"));
  assert.ok(
    manuscriptFiles.some((name) => name.endsWith(".md")),
    "学术写作应将文稿写入 manuscript/",
  );
  await assert.rejects(stat(path.join(academic, "chapters")), {
    code: "ENOENT",
  });
  await page
    .getByTestId("paper-reading")
    .getByText("模拟模式的学术章节正文")
    .waitFor();
  await page.waitForFunction(
    () =>
      document
        .querySelector('[data-testid="worker-status"]')
        ?.textContent?.includes("待命"),
    null,
    { timeout: 15000 },
  );
  console.log(
    "PASS  学术多 Agent 写入 manuscript/ 并在纸面显示，未创建 chapters/",
  );

  // 重启后恢复同一个学术项目、场景与文稿
  page = await restart();
  assert.equal(await expectProject(page, academic, "academic"), academicId);
  await expectAcademicWorkspace(page);
  await page.waitForFunction(
    () =>
      document.querySelector('[data-testid="academic-scenario-select"]')
        ?.value === "patent",
  );
  await page.getByTestId("paper-reading").waitFor();
  console.log("PASS  重开应用后恢复同一学术项目、场景与已写文稿");

  // 学术项目进入设置页可看到六角色模型分配并返回工作区
  await page.getByTestId("rail-settings").click();
  const settings = page.getByTestId("settings");
  await settings.waitFor();
  await settings.getByText("调研", { exact: true }).waitFor();
  await settings.getByText("记录员", { exact: true }).waitFor();
  await page.getByTestId("rail-workspace").click();
  await expectAcademicWorkspace(page);
  console.log("PASS  学术项目设置页显示六角色模型配置并可返回工作区");

  // 切回小说项目
  await app.evaluate(({ dialog }) => {
    dialog.showOpenDialog = async () => {
      throw new Error("切换不应打开文件夹对话框");
    };
  });
  const card = page.getByTestId("project-card");
  const options = page.getByTestId("project-option");
  await card.click();
  await options.first().waitFor();
  assert.equal(await options.count(), 2);
  assert.equal(await options.first().getAttribute("aria-current"), "true");
  await page
    .locator(".project-controls")
    .screenshot({ path: "artifacts/project-switch.png" });
  await card.click();
  assert.equal(await options.count(), 0);
  await page.getByTestId("project-card").click();
  await options.filter({ hasText: path.basename(novel) }).click();
  await options.first().waitFor({ state: "detached" });
  assert.equal(await expectProject(page, novel, "novel"), novelId);
  await expectNovelWorkspace(page);
  console.log("PASS  从学术项目重新打开小说，恢复五角色与小说工作台");

  page = await restart();
  assert.equal(await expectProject(page, novel, "novel"), novelId);
  await expectNovelWorkspace(page);
  console.log("PASS  再次重开后恢复最近打开的小说项目");

  await createProject(page, legacy, "novel");
  assert.equal(await expectProject(page, legacy, "novel"), legacyId);
  await expectNovelWorkspace(page);
  await page.getByTestId("paper-sheet").getByText(legacyText).waitFor();
  await page.getByTestId("edit-paper").waitFor();
  console.log("PASS  缺少 kind 的旧描述符沿用原项目 ID，并按小说打开章节");
  await page.getByTestId("project-card").click();
  const rows = page.locator(".project-row");
  await rows.first().locator(".project-grip").dragTo(rows.last());
  await rows
    .last()
    .filter({ hasText: path.basename(legacy) })
    .waitFor();
  await rows.last().locator(".project-manage").click();
  const manager = page.getByRole("dialog", { name: "管理项目" });
  await manager.getByRole("textbox").fill("学位论文");
  await manager.getByRole("combobox").selectOption("academic");
  await manager.screenshot({ path: "artifacts/project-management.png" });
  await manager.getByText("保存").click();
  await expectAcademicWorkspace(page);
  page = await restart();
  await expectAcademicWorkspace(page);
  await page.getByTestId("project-card").click();
  await page
    .locator(".project-row")
    .last()
    .filter({ hasText: "学位论文" })
    .waitFor();
  console.log("PASS 拖动排序、改名、切换类型及重启");
  for (const response of [2, 1, 0]) {
    await stubFolderDialog(legacy);
    await app.evaluate(({ dialog }, response) => {
      dialog.showMessageBox = async (opts) => {
        if (opts.title !== "项目类型冲突") throw new Error("缺少冲突提示");
        return { response };
      };
    }, response);
    await page.getByTestId("new-project").click();
    await page.getByTestId("new-project-choose-folder").click();
    if (response === 2)
      await page.getByTestId("new-project-dialog").getByText("取消").click();
    await page.getByTestId("new-project-dialog").waitFor({ state: "hidden" });
    const snapshot = await page.evaluate(() =>
      window.wordhub.invoke("workspace.getSnapshot", undefined),
    );
    assert.equal(snapshot.projectId, legacyId);
    assert.equal(snapshot.projectKind, response === 0 ? "novel" : "academic");
  }
  await expectNovelWorkspace(page);
  await page.getByTestId("project-card").click();
  await page
    .locator(".project-row")
    .filter({ hasText: "学位论文" })
    .locator(".project-manage")
    .click();
  await page.getByText("删除项目").click();
  await page.getByText("确认移除").click();
  await page.getByRole("dialog").waitFor({ state: "hidden" });
  const remaining = await page.evaluate(() =>
    window.wordhub.invoke("project.listRecent", undefined),
  );
  assert.deepEqual(
    remaining.projects.map((p) => p.id),
    [academicId, novelId],
  );
  await expectAcademicWorkspace(page);
  const currentCard = page.getByTestId("project-card");
  if ((await currentCard.getAttribute("aria-expanded")) === "false")
    await currentCard.click();
  await page.locator(".project-row").nth(1).waitFor();
  assert.equal(await page.locator(".project-row").count(), 2);
  await createProject(page, legacy, "novel");
  await page.getByTestId("paper-sheet").getByText(legacyText).waitFor();
  console.log("PASS 同路径冲突三种处理及移除后恢复原文");
} finally {
  await closeApp(app);
  await rm(temp, {
    recursive: true,
    force: true,
    maxRetries: 5,
    retryDelay: 400,
  });
}
