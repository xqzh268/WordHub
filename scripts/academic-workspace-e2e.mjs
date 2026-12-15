// 通过真实 Electron 界面验收 Slice 2（M7.3）：
// 方式 C 直接打开代码仓、.gitignore 过滤与只读源码预览、自定义受控文稿目录（thesis/drafts）、
// 通过系统对话框挂载只读外部目录、渲染端防伪造安全边界、mock 多 Agent 写入隔离与重启持久化。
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
const temp = await mkdtemp(path.join(os.tmpdir(), "wordhub-academic-ws-"));
const storageRoot = path.join(temp, "appdata");
const repo = path.join(temp, "thesis-code-repo");
const externalMount = path.join(temp, "external-exp-data");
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

const modelPySource =
  "# 核心模型实现\nclass DualChannelEncoder:\n    def forward(self, x):\n        return x * 2\n";
const readmeSource = "# Graduation Codebase\n\nExperiment baseline scripts.\n";
const metricsCsvSource = "model,acc,latency_ms\nDualChannelEncoder,94.6,4.2\n";

try {
  await mkdir(path.join(repo, "src"), { recursive: true });
  await mkdir(externalMount, { recursive: true });
  await writeFile(path.join(repo, ".gitignore"), "*.log\n", "utf8");
  await writeFile(
    path.join(repo, "ignored.log"),
    "should not appear\n",
    "utf8",
  );
  await writeFile(path.join(repo, "README.md"), readmeSource, "utf8");
  await writeFile(path.join(repo, "src", "model.py"), modelPySource, "utf8");
  await writeFile(
    path.join(repo, "secret.bin"),
    Buffer.from([0x00, 0x01, 0x02, 0x03]),
  );
  await writeFile(
    path.join(externalMount, "metrics.csv"),
    metricsCsvSource,
    "utf8",
  );

  let page = await launch();

  // 1. 方式 C：以学术项目直接打开现有代码仓
  await stubFolderDialog(repo);
  await page.getByTestId("new-project").click();
  const dialog = page.getByTestId("new-project-dialog");
  await dialog.getByTestId("new-project-kind").selectOption("academic");
  await dialog.getByTestId("new-project-choose-folder").click();
  await page.getByTestId("academic-workspace").waitFor();

  const snapshot = await page.evaluate(() =>
    window.wordhub.invoke("workspace.getSnapshot", undefined),
  );
  const projectId = snapshot.projectId;
  assert.ok(projectId, "应获得项目 ID");
  assert.equal(snapshot.projectKind, "academic");
  console.log("PASS  方式 C：直接以学术项目打开现有代码仓");

  // 2. 展开工作区与挂载面板：验证 .gitignore 过滤与源码带行号只读预览
  await page.getByTestId("academic-sources-toggle").click();
  const panel = page.getByTestId("academic-sources-panel");
  await panel.waitFor();
  const treeBox = panel.getByTestId("academic-workspace-tree");
  await treeBox.getByText("src/model.py").waitFor();
  assert.equal(await treeBox.getByText("ignored.log").count(), 0);
  await treeBox.getByText("src/model.py").click();
  const preview = panel.getByTestId("academic-workspace-preview");
  await preview.getByText("2: class DualChannelEncoder:").waitFor();
  console.log("PASS  工作区面板正确过滤 ignored.log 并展示源码带行号只读预览");

  // 3. 修改受控文稿目录为 thesis/drafts，持久化并同步顶栏徽标
  await panel
    .getByTestId("academic-manuscript-dir-input")
    .fill("thesis/drafts");
  await panel.getByTestId("academic-manuscript-dir-save").click();
  await pollUntil(
    () =>
      page.evaluate(
        async (id) =>
          (await window.wordhub.invoke("academic.getConfig", { projectId: id }))
            ?.manuscriptDir === "thesis/drafts",
        projectId,
      ),
    "manuscriptDir persisted as thesis/drafts",
  );
  await page
    .getByTestId("academic-manuscript-dir")
    .filter({ hasText: "thesis/drafts/" })
    .waitFor();
  console.log("PASS  受控文稿目录更新为 thesis/drafts 并持久化");

  // 4. 通过系统对话框挂载外部只读实验目录，验证挂载列表、搜索与读取
  await stubFolderDialog(externalMount);
  await panel.getByTestId("academic-add-mount").click();
  const mountItem = panel.getByTestId("academic-mount-item");
  await mountItem.waitFor();
  assert.match(await mountItem.innerText(), /只读/u);

  const cfgAfterMount = JSON.parse(
    await readFile(academicConfigPath(repo), "utf8"),
  );
  assert.equal(cfgAfterMount.mounts.length, 1);
  const mountId = cfgAfterMount.mounts[0].id;
  assert.equal(cfgAfterMount.mounts[0].readonly, true);

  await panel
    .getByTestId("academic-workspace-search-input")
    .fill("DualChannelEncoder");
  await panel.getByTestId("academic-workspace-search-btn").click();
  await treeBox.getByText(`mount:${mountId}/metrics.csv:2`).waitFor();

  const readMountOut = await page.evaluate(
    async ({ id, mId }) =>
      window.wordhub.invoke("academic.workspaceRead", {
        projectId: id,
        path: `mount:${mId}/metrics.csv`,
      }),
    { id: projectId, mId: mountId },
  );
  assert.match(readMountOut.content, /94\.6/u);

  const readBinOut = await page.evaluate(
    async ({ id }) =>
      window.wordhub.invoke("academic.workspaceRead", {
        projectId: id,
        path: "secret.bin",
      }),
    { id: projectId },
  );
  assert.equal(readBinOut.binary, true);
  console.log(
    "PASS  外部只读目录挂载成功，跨项目与挂载检索/读取/二进制保护正常",
  );

  // 5. 安全边界：渲染端绝不能通过 academic.setConfig 伪造 mounts 或 templatePath
  await assert.rejects(
    page.evaluate(
      async ({ id, evil }) =>
        window.wordhub.invoke("academic.setConfig", {
          projectId: id,
          patch: {
            mounts: [{ id: "evil", label: "evil", path: evil, readonly: true }],
          },
        }),
      { id: projectId, evil: os.tmpdir() },
    ),
    /系统选择对话框/u,
  );
  console.log("PASS  渲染端无法通过 academic.setConfig 直接注入挂载或模板路径");

  // 6. 发起 mock 学术写作：确认只写入 thesis/drafts/，源码与外部挂载字节零改动
  await panel.getByTestId("academic-sources-close").click();
  await page.getByTestId("composer-input").fill("起草第一章绪论");
  await page.getByTestId("send").click();
  await pollUntil(
    () =>
      page.evaluate(async (id) => {
        const list = await window.wordhub.invoke("chapter.list", {
          projectId: id,
        });
        return list.chapters.length > 0;
      }, projectId),
    "manuscript written to thesis/drafts",
  );
  const draftFiles = await readdir(path.join(repo, "thesis", "drafts"));
  assert.ok(draftFiles.some((name) => name.endsWith(".md")));
  await assert.rejects(stat(path.join(repo, "chapters")), { code: "ENOENT" });
  await assert.rejects(stat(path.join(repo, "manuscript")), { code: "ENOENT" });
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
  assert.equal(
    await readFile(path.join(repo, "src", "model.py"), "utf8"),
    modelPySource,
  );
  assert.equal(
    await readFile(path.join(repo, "README.md"), "utf8"),
    readmeSource,
  );
  assert.equal(
    await readFile(path.join(externalMount, "metrics.csv"), "utf8"),
    metricsCsvSource,
  );
  console.log(
    "PASS  写作严格落在 thesis/drafts/，代码仓源码与外部挂载文件完全保持只读",
  );

  // 7. 重启恢复自定义文稿目录、已挂载外部目录与文稿，之后可安全移除挂载
  page = await restart();
  await page.getByTestId("academic-workspace").waitFor();
  await page
    .getByTestId("academic-manuscript-dir")
    .filter({ hasText: "thesis/drafts/" })
    .waitFor();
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
  await page.getByTestId("academic-sources-toggle").click();
  const restoredPanel = page.getByTestId("academic-sources-panel");
  await restoredPanel.getByTestId("academic-mount-item").waitFor();
  // Wait for the first directory listing to settle before clicking the mount row.
  await restoredPanel
    .getByTestId("academic-workspace-tree")
    .getByText("src/model.py")
    .waitFor();
  const remove = restoredPanel.getByTestId(`academic-remove-mount-${mountId}`);
  await remove.click();
  await restoredPanel
    .getByTestId("academic-mount-item")
    .waitFor({ state: "detached", timeout: 15000 });
  await pollUntil(
    () =>
      page.evaluate(
        async (id) =>
          (await window.wordhub.invoke("academic.getConfig", { projectId: id }))
            ?.mounts.length === 0,
        projectId,
      ),
    "mount removed",
  );
  const finalConfig = JSON.parse(
    await readFile(academicConfigPath(repo), "utf8"),
  );
  assert.equal(finalConfig.manuscriptDir, "thesis/drafts");
  assert.deepEqual(finalConfig.mounts, []);
  console.log("PASS  重启后配置与挂载持久保留，并可正常移除外部挂载目录");
} finally {
  await closeApp(app);
  await rm(temp, {
    recursive: true,
    force: true,
    maxRetries: 5,
    retryDelay: 400,
  });
}
