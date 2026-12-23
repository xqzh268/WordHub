// M7.1 LaTeX 工作台的 Electron 端到端：编辑保存、外部修改冲突、主文件选择、
// 引擎设置、项目编译信任、编译状态和诊断定位。
// 使用 mock 模式、隔离的用户数据目录，引擎用 scripts/fixtures/fake-tectonic.mjs（不下载 21MB）。
import assert from "node:assert/strict";
import {
  cp,
  mkdir,
  mkdtemp,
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
const fakeEngine = path.join(root, "scripts", "fixtures", "fake-tectonic.mjs");
const shots = path.join(root, "artifacts", "latex-ui");
const temp = await mkdtemp(path.join(os.tmpdir(), "wordhub-latex-ipc-"));
const storageRoot = path.join(temp, "appdata");
const external = path.join(temp, "external-paper");
const fresh = path.join(temp, "fresh-paper");
const secretFile = path.join(temp, "outside-secret.txt");
const freshSourcePath = path.join(fresh, "main.tex");
const localTectonic = path.join(
  root,
  "artifacts",
  "tectonic-spike",
  "engine",
  "tectonic.exe",
);
const localTectonicCache = path.join(
  root,
  "artifacts",
  "tectonic-spike",
  "cache-gbt2025-cold",
);
const chapterPath = "chapters/introduction.tex";
const chapterSource =
  "\\section{引言}\n这里是正文。\n\\WordHubUndefinedProbe\n";
const alternateMain = "manuscript.tex";

const {
  ELECTRON_RUN_AS_NODE,
  DEEPSEEK_API_KEY: _ambientKey,
  WORDHUB_DEEPSEEK_API_KEY: _appKey,
  WORDHUB_DEMO: _demo,
  WORDHUB_MOCK: _mock,
  WORDHUB_TECTONIC_PATH: _engine,
  ...env
} = process.env;

let app;
const pageErrors = [];
async function launch({ mock = true } = {}) {
  app = await _electron.launch({
    executablePath: electronBinary,
    args: [...mainArgs(root), `--user-data-dir=${storageRoot}`],
    cwd: root,
    env: {
      ...env,
      ...(mock ? { WORDHUB_MOCK: "1" } : {}),
      WORDHUB_TECTONIC_PATH: fakeEngine,
      WORDHUB_WORKSPACE_ROOT: root,
    },
  });
  const page = await app.firstWindow({ timeout: 15000 });
  page.setDefaultTimeout(15000);
  page.on("pageerror", (error) =>
    pageErrors.push(String(error?.stack || error)),
  );
  await page.waitForFunction(
    async () =>
      (await window.wordhub?.invoke("workspace.getSnapshot", undefined))
        ?.worker === "ready",
    null,
    { polling: 100 },
  );
  return page;
}
async function restart(options) {
  await closeApp(app);
  app = undefined;
  return launch(options);
}
async function stubFolderDialog(folder) {
  await app.evaluate(({ dialog }, selected) => {
    dialog.showOpenDialog = async () => ({
      canceled: false,
      filePaths: [selected],
    });
  }, folder);
}
async function createProject(page, folder, kind) {
  await stubFolderDialog(folder);
  await page.getByTestId("new-project").click();
  const dialog = page.getByTestId("new-project-dialog");
  await dialog.getByTestId("new-project-kind").selectOption(kind);
  await dialog.getByTestId("new-project-choose-folder").click();
  await page
    .getByTestId("project-card")
    .filter({ hasText: path.basename(folder) })
    .waitFor();
  const snapshot = await page.evaluate(() =>
    window.wordhub.invoke("workspace.getSnapshot", undefined),
  );
  assert.equal(snapshot.projectKind, kind);
  return snapshot.projectId;
}
const mainPath = path.join(external, "main.tex");
const setMain = (source) => writeFile(mainPath, source);
const article = (body) =>
  `\\documentclass{article}\n\\begin{document}\n${body}\n\\end{document}\n`;
const compileViaIpc = (
  page,
  projectId,
  mainFile = "main.tex",
  onlyCached = false,
) =>
  page.evaluate((input) => window.wordhub.invoke("latex.compile", input), {
    projectId,
    mainFile,
    ...(onlyCached ? { onlyCached: true } : {}),
  });
const readPdfViaIpc = (page, projectId) =>
  page.evaluate(
    (id) => window.wordhub.invoke("latex.readPdf", { projectId: id }),
    projectId,
  );
async function renderedPageColor(page, expected, number = 1) {
  const preview = page.getByTestId("latex-pdf-preview");
  const status = page.getByTestId("latex-pdf-status");

  await page.waitForFunction(
    ({ expected, number }) => {
      const canvas = document.querySelector(
        `.latex-pdf-page:nth-child(${number}) canvas`,
      );
      if (!canvas?.width || !canvas.height) return false;
      const context = canvas.getContext("2d", { willReadFrequently: true });
      if (!context) return false;
      const pixel = context.getImageData(
        Math.floor(canvas.width / 2),
        Math.floor(canvas.height / 2),
        1,
        1,
      ).data;
      return expected.every(
        (value, channel) => Math.abs(pixel[channel] - value) < 20,
      );
    },
    { expected, number },
  );
  return { preview, status };
}
async function renderedInkPages(page, expectedCount) {
  const preview = page.getByTestId("latex-pdf-preview");
  const canvases = preview.locator("canvas");
  await page.waitForFunction((expectedCount) => {
    const items = document.querySelectorAll(
      '[data-testid="latex-pdf-preview"] canvas',
    );
    return (
      items.length === expectedCount &&
      [...items].every((canvas) => {
        if (!canvas.width || !canvas.height) return false;
        const context = canvas.getContext("2d", { willReadFrequently: true });
        if (!context) return false;
        const { data } = context.getImageData(
          0,
          0,
          canvas.width,
          canvas.height,
        );
        let nonWhite = 0;
        for (let index = 0; index < data.length; index += 4 * 16) {
          if (
            data[index] < 235 ||
            data[index + 1] < 235 ||
            data[index + 2] < 235
          )
            nonWhite += 1;
        }
        return nonWhite > 10;
      })
    );
  }, expectedCount);
  return {
    preview,
    canvases: await canvases.count(),
    dimensions: await canvases.evaluateAll((items) =>
      items.map((canvas) => ({ width: canvas.width, height: canvas.height })),
    ),
  };
}
const fileItem = (page, file) =>
  page.locator(".latex-file-item").filter({
    has: page.getByText(file, { exact: true }),
  });
const editorSelector = '[data-testid="latex-editor"] .cm-content';
const waitForEditorContent = (page, content) =>
  page.waitForFunction(
    ({ selector, content }) => {
      const lines = [...document.querySelectorAll(`${selector} .cm-line`)];
      return (
        lines.length > 0 &&
        lines.map((line) => line.textContent).join("\n") === content
      );
    },
    { selector: editorSelector, content },
  );
const waitForEditorCursor = (page, line, column) =>
  page.waitForFunction(
    ({ selector, line, column }) => {
      const content = document.querySelector(selector);
      const selection = getSelection();
      const target = content?.querySelectorAll(".cm-line")[line - 1];
      if (
        !target ||
        document.activeElement !== content ||
        !selection?.isCollapsed ||
        !target.contains(selection.anchorNode)
      ) {
        return false;
      }
      const beforeCursor = document.createRange();
      beforeCursor.setStart(target, 0);
      beforeCursor.setEnd(selection.anchorNode, selection.anchorOffset);
      return beforeCursor.toString().length + 1 === column;
    },
    { selector: editorSelector, line, column },
  );
const exists = (file) =>
  stat(file).then(
    () => true,
    () => false,
  );
const pass = (message) => console.log(`PASS  ${message}`);

try {
  await Promise.all([
    mkdir(path.join(external, "chapters"), { recursive: true }),
    mkdir(fresh),
    mkdir(shots, { recursive: true }),
  ]);
  const initialSource = article("Hi");
  await setMain(initialSource);
  await writeFile(path.join(external, chapterPath), chapterSource);
  await writeFile(path.join(external, alternateMain), article("Another entry"));
  await writeFile(secretFile, "TOP-SECRET-CONTENT", "utf8");
  // 预置一点缓存，检查设置页能显示大小并清理
  const cacheDir = path.join(storageRoot, "engines", "tectonic-cache");
  await mkdir(cacheDir, { recursive: true });
  await writeFile(path.join(cacheDir, "bundle.bin"), Buffer.alloc(2048));

  let page = await launch();

  // 1. 设置页 LaTeX 引擎区
  await page.getByTestId("rail-settings").click();
  await page.getByTestId("settings-tab-writing").click();
  const section = page.getByTestId("latex-engine");
  await section.waitFor();
  await page.getByTestId("latex-engine-state").getByText("未安装").waitFor();
  assert.match(await section.innerText(), /未签名|没有代码签名/u);
  assert.equal(await page.getByTestId("latex-install").isEnabled(), true);
  assert.equal(
    await page.getByTestId("latex-cache-size").innerText(),
    "2.0 KB",
  );
  await page.getByTestId("latex-engine").scrollIntoViewIfNeeded();
  await section.screenshot({
    path: path.join(shots, "settings-latex-engine.png"),
  });
  await page.getByTestId("latex-clear-cache").click();
  await page.getByTestId("latex-notice").getByText("缓存已清理").waitFor();
  assert.equal(await page.getByTestId("latex-cache-size").innerText(), "0 B");
  assert.equal(await exists(path.join(cacheDir, "bundle.bin")), false);
  assert.deepEqual(
    await page.evaluate(() =>
      window.wordhub.invoke("latex.cancelInstall", undefined),
    ),
    { canceled: false },
  );
  pass("设置页显示引擎状态（未安装、未签名提示）、缓存大小，并可清理缓存");

  // 2. 链接已有文件夹：未信任
  await page.getByTestId("rail-workspace").click();
  const externalId = await createProject(page, external, "academic");
  await page.getByTestId("latex-trust-banner").waitFor();
  assert.match(
    await page.getByTestId("latex-trust-banner").innerText(),
    /来自外部.*读写项目外/su,
  );
  assert.equal(await page.getByTestId("latex-compile").isDisabled(), true);
  await page.screenshot({ path: path.join(shots, "trust-banner.png") });
  const refused = await compileViaIpc(page, externalId);
  assert.equal(refused.status, "untrusted");
  assert.equal(await exists(path.join(external, ".wordhub", "build")), false);
  assert.deepEqual(
    await page.evaluate(
      (id) => window.wordhub.invoke("latex.trustStatus", { projectId: id }),
      externalId,
    ),
    { trusted: false, reason: "untrusted" },
  );
  pass(
    "链接已有文件夹的学术项目显示信任横幅，编译被拒绝（untrusted）且未创建输出目录",
  );

  // 项目文件夹内伪造的信任标记无效
  await writeFile(
    path.join(external, ".wordhub", "latex-trust.json"),
    JSON.stringify({ trusted: true }),
  );
  assert.equal((await compileViaIpc(page, externalId)).status, "untrusted");
  pass("项目文件夹内自带的信任标记无效");

  // 3. 信任后用假引擎编译
  await page.getByTestId("latex-trust-button").click();
  await page.getByTestId("latex-trust-banner").waitFor({ state: "detached" });
  const compileButton = page.getByTestId("latex-compile");
  await compileButton.and(page.getByTitle("完整编译 main.tex")).waitFor();
  assert.equal(await compileButton.isEnabled(), true);
  await compileButton.click();
  const status = page.getByTestId("latex-compile-status");
  await page
    .locator('[data-testid="latex-compile-status"][data-status="succeeded"]')
    .waitFor();
  assert.match(await status.innerText(), /编译成功/u);
  const pdf = path.join(external, ".wordhub", "build", "latex", "main.pdf");
  assert.match(await readFile(pdf, "utf8"), /^%PDF/u);
  await waitForEditorContent(page, initialSource);
  const editor = page.locator(editorSelector);
  const saveButton = page.getByTestId("latex-save");
  let rendered = await renderedPageColor(page, [255, 0, 0]);
  assert.equal(await rendered.status.getAttribute("data-status"), "ready");
  const firstPreview = await readPdfViaIpc(page, externalId);
  assert.equal(firstPreview.status, "ready");
  assert.equal(firstPreview.mainFile, "main.tex");
  assert.equal(firstPreview.stale, false);
  assert.ok(firstPreview.data instanceof Uint8Array);
  pass("有效 PDF 已由 PDF.js 渲染为红色画布，IPC 返回当前项目预览");
  const trustFile = JSON.parse(
    await readFile(path.join(storageRoot, "latex-trust.json"), "utf8"),
  );
  assert.equal(trustFile.projects[externalId].reason, "user");
  assert.equal(
    (
      await readFile(path.join(external, ".wordhub", "project.json"), "utf8")
    ).includes("trusted"),
    false,
  );
  pass(
    "点击信任后编译成功，PDF 输出在项目 .wordhub/build/latex，信任状态存于应用数据目录",
  );

  // 每次成功编译会刷新画布；失败编译显示上一份成功预览并标记过期。
  const twoPageSource = article("%FAKE-PDF-TWO-PAGES");
  await editor.fill(twoPageSource);
  await saveButton.click();
  await page
    .locator('[data-testid="latex-save-status"][data-status="saved"]')
    .waitFor();
  await compileButton.click();
  await page
    .locator('[data-testid="latex-compile-status"][data-status="succeeded"]')
    .waitFor();
  rendered = await renderedPageColor(page, [0, 0, 255]);
  assert.equal(await rendered.status.getAttribute("data-status"), "ready");
  await page.getByRole("button", { name: "下一页" }).click();
  rendered = await renderedPageColor(page, [0, 255, 0], 2);
  await page.getByText("2 / 2", { exact: true }).waitFor();
  const refreshedPreview = await readPdfViaIpc(page, externalId);
  assert.equal(refreshedPreview.status, "ready");
  assert.notEqual(refreshedPreview.revision, firstPreview.revision);
  assert.equal(refreshedPreview.stale, false);
  pass("成功重编后画布更新为蓝、绿两页，预览修订号已变化");

  const failedSource = article("%FAKE-FAIL");
  await editor.fill(failedSource);
  await saveButton.click();
  await page
    .locator('[data-testid="latex-save-status"][data-status="saved"]')
    .waitFor();
  await compileButton.click();
  await page
    .locator('[data-testid="latex-compile-status"][data-status="failed"]')
    .waitFor();
  rendered = await renderedPageColor(page, [0, 0, 255]);
  assert.equal(await rendered.status.getAttribute("data-status"), "stale");
  const stalePreview = await readPdfViaIpc(page, externalId);
  assert.equal(stalePreview.status, "ready");
  assert.equal(stalePreview.stale, true);
  assert.equal(stalePreview.revision, refreshedPreview.revision);
  pass("失败重编标记预览过期，画布继续显示上次成功的蓝、绿两页");

  // 离线编译只允许使用缓存中的宏包。假引擎用缓存标记文件模拟命中和缺失。
  const offlineCacheMarker = path.join(cacheDir, "fake-offline-package.sty");
  await writeFile(offlineCacheMarker, "cached fixture\n");
  const engineStatusWithOfflineCache = await page.evaluate(() =>
    window.wordhub.invoke("latex.engineStatus", undefined),
  );
  assert.equal(engineStatusWithOfflineCache.state, "missing");
  assert.equal(
    engineStatusWithOfflineCache.cacheBytes,
    (await stat(offlineCacheMarker)).size,
  );
  await setMain(article("%FAKE-OFFLINE-PACKAGE\n%FAKE-PDF-TWO-PAGES"));
  const offlineHit = await compileViaIpc(page, externalId, "main.tex", true);
  assert.equal(offlineHit.status, "succeeded");
  const offlineHitPreview = await readPdfViaIpc(page, externalId);
  assert.equal(offlineHitPreview.status, "ready");
  assert.equal(offlineHitPreview.stale, false);
  assert.notEqual(offlineHitPreview.revision, refreshedPreview.revision);
  pass(
    "缓存命中时通过 Electron IPC 以 --only-cached 编译成功，并更新 PDF 快照",
  );

  await rm(offlineCacheMarker, { force: true });
  const engineStatusWithoutOfflineCache = await page.evaluate(() =>
    window.wordhub.invoke("latex.engineStatus", undefined),
  );
  assert.equal(engineStatusWithoutOfflineCache.cacheBytes, 0);
  const offlineMiss = await compileViaIpc(page, externalId, "main.tex", true);
  assert.equal(offlineMiss.status, "offline-cache-miss");
  const offlineMissPreview = await readPdfViaIpc(page, externalId);
  assert.equal(offlineMissPreview.status, "ready");
  assert.equal(offlineMissPreview.stale, true);
  assert.equal(offlineMissPreview.revision, offlineHitPreview.revision);
  assert.equal(offlineMissPreview.lastFailure, "offline-cache-miss");
  pass("缓存缺失返回 offline-cache-miss，并保留上一份成功 PDF 但标记过期");

  await setMain(article("%FAKE-FAIL"));
  const offlineFailure = await compileViaIpc(
    page,
    externalId,
    "main.tex",
    true,
  );
  assert.equal(offlineFailure.status, "failed");
  const offlineFailurePreview = await readPdfViaIpc(page, externalId);
  assert.equal(offlineFailurePreview.status, "ready");
  assert.equal(offlineFailurePreview.stale, true);
  assert.equal(offlineFailurePreview.revision, offlineHitPreview.revision);
  assert.equal(offlineFailurePreview.lastFailure, "failed");
  pass("离线编译普通失败后仍保留最后一次成功 PDF 快照");

  // 在 CodeMirror 中编辑并保存，再重新打开源文件读回。
  assert.equal(await editor.getAttribute("contenteditable"), "true");
  const savedSource = article("作者写入的新内容");
  await editor.fill(savedSource);
  await saveButton.click();
  await page
    .locator('[data-testid="latex-save-status"][data-status="saved"]')
    .waitFor();
  assert.equal(await readFile(mainPath, "utf8"), savedSource);
  await page.getByTestId("latex-tree").click();
  await fileItem(page, chapterPath).click();
  await waitForEditorContent(page, chapterSource);
  assert.match(await compileButton.getAttribute("title"), /main\.tex/u);
  const files = await page.evaluate(
    (id) => window.wordhub.invoke("latex.files", { projectId: id }),
    externalId,
  );
  assert.equal(files.mainFile, "main.tex");
  await page.getByTestId("latex-tree").click();
  await fileItem(page, "main.tex").click();
  await waitForEditorContent(page, savedSource);
  pass("CodeMirror 修改已保存并读回，浏览章节保留原编译入口");

  // 在另一个写入者保存之后，旧版本提交应保留两份内容供用户处理。
  const localDraft = article("编辑器中的草稿");
  const externalSource = article("外部编辑后的版本");
  await editor.fill(localDraft);
  await setMain(externalSource);
  await saveButton.click();
  const conflict = page.getByTestId("latex-save-conflict");
  await conflict.waitFor();
  await waitForEditorContent(page, localDraft);
  assert.equal(await readFile(mainPath, "utf8"), externalSource);
  await page.getByTestId("latex-reload").click();
  await page.getByTestId("latex-reload-confirm").click();
  await waitForEditorContent(page, externalSource);
  await conflict.waitFor({ state: "detached" });
  pass("外部修改触发保存冲突并保留草稿，确认重载后显示最新磁盘版本");

  // 4. 失败诊断可以跨文件跳转，切换时保留各文件的草稿。
  const diagnosticSource = article(`%FAKE-DIAGNOSTICS ${chapterPath}`);
  await setMain(diagnosticSource);
  await page.getByTestId("latex-reload").click();
  await waitForEditorContent(page, diagnosticSource);
  const mainDraft = article("主文件草稿");
  await editor.fill(mainDraft);
  await compileButton.click();
  await page
    .locator('[data-testid="latex-compile-status"][data-status="failed"]')
    .waitFor();
  const diagnostics = page.getByTestId("latex-diagnostics");
  const chapterDiagnostic = diagnostics
    .getByTestId("latex-diagnostic-jump")
    .and(page.locator(`[data-path="${chapterPath}"][data-line="3"]`));
  const mainDiagnostic = diagnostics
    .getByTestId("latex-diagnostic-jump")
    .and(page.locator('[data-path="main.tex"][data-line="2"]'));
  await chapterDiagnostic.getByText("Undefined control sequence").waitFor();
  await chapterDiagnostic.click();
  await waitForEditorContent(page, chapterSource);
  await waitForEditorCursor(page, 3, 1);

  const draftStatus = page.locator(
    '[data-testid="latex-save-status"][data-status="dirty"]',
  );
  const chapterDraft = chapterSource.replace(
    "这里是正文。",
    "这里是章节草稿。",
  );
  await editor.fill(chapterDraft);
  await draftStatus.waitFor();
  await page.getByRole("button", { name: /^诊断 / }).click();
  await mainDiagnostic.click();
  await waitForEditorContent(page, mainDraft);
  await waitForEditorCursor(page, 2, 1);
  await draftStatus.waitFor();
  await page.getByRole("button", { name: /^诊断 / }).click();
  await chapterDiagnostic.click();
  await waitForEditorContent(page, chapterDraft);
  await waitForEditorCursor(page, 3, 1);
  await draftStatus.waitFor();

  await editor.press("ArrowRight");
  await waitForEditorCursor(page, 3, 2);
  await page.getByRole("button", { name: /^诊断 / }).click();
  await chapterDiagnostic.click();
  await waitForEditorCursor(page, 3, 1);
  assert.equal(await readFile(mainPath, "utf8"), diagnosticSource);
  assert.equal(
    await readFile(path.join(external, chapterPath), "utf8"),
    chapterSource,
  );
  pass("编译诊断可跨文件和重复定位光标，保留两份未保存草稿及磁盘版本");

  // 5. 停止按钮
  await setMain("%FAKE-SLOW\n");
  await compileButton.click();
  await page
    .locator('[data-testid="latex-compile-status"][data-status="running"]')
    .waitFor();
  assert.equal(await page.getByTestId("latex-stop").isEnabled(), true);
  await page.getByTestId("latex-stop").click();
  await page
    .locator('[data-testid="latex-compile-status"][data-status="aborted"]')
    .waitFor();
  assert.match(await status.innerText(), /已停止/u);
  pass("编译中点击停止，状态变为已停止");

  // 6. 单项目单编译：第二个请求取代第一个
  const first = compileViaIpc(page, externalId);
  await page.waitForTimeout(800);
  await setMain("\\documentclass{article}\n");
  const second = compileViaIpc(page, externalId);
  assert.equal((await first).status, "aborted");
  assert.equal((await second).status, "succeeded");
  pass("同一项目的第二次编译取代第一次（第一次 aborted，第二次 succeeded）");

  // 7. 读取项目外文件：警告并上报路径，不含内容
  await setMain(`%FAKE-READ ${secretFile}\n`);
  await compileButton.click();
  await page.getByTestId("latex-outside-warning").waitFor();
  assert.match(
    await page.getByTestId("latex-outside-warning").innerText(),
    /outside-secret\.txt/u,
  );
  const outside = await compileViaIpc(page, externalId);
  assert.equal(outside.readOutsideProject, true);
  assert.deepEqual(outside.outsidePaths, [secretFile]);
  assert.equal(JSON.stringify(outside).includes("TOP-SECRET-CONTENT"), false);
  pass(
    "读取项目外绝对路径时界面警告，结果带 readOutsideProject 与路径（不含内容）",
  );

  // 7.5 实时预览载入损坏的草稿 PDF 时保留上一份文档；旧代码会在替换时提前销毁
  // 旧文档，后续缩放触发 PdfPage.getPage 同步抛错并卸载整个 React 树（白屏）。
  await renderedPageColor(page, [255, 0, 0]);
  await page.getByTestId("latex-tree").click();
  await fileItem(page, "main.tex").click();
  await waitForEditorContent(page, mainDraft);
  await page.getByTestId("latex-live").check();
  await page
    .locator('[data-testid="latex-pdf-status"][data-status="draft"]')
    .waitFor();
  rendered = await renderedPageColor(page, [255, 0, 0]);
  await editor.fill(article("%FAKE-BAD-PDF"));
  const pdfStatus = page.getByTestId("latex-pdf-status");
  await page
    .locator('[data-testid="latex-pdf-status"][data-status="error"]')
    .waitFor();
  assert.match(await pdfStatus.innerText(), /保留上次结果/u);
  rendered = await renderedPageColor(page, [255, 0, 0]);
  await page.getByRole("button", { name: "放大" }).click();
  await page.getByText("110%", { exact: true }).waitFor();
  rendered = await renderedPageColor(page, [255, 0, 0]);
  assert.equal(await rendered.status.getAttribute("data-status"), "error");
  assert.ok((await page.locator("body").innerText()).trim().length > 0);
  assert.deepEqual(pageErrors, []);
  await page.getByTestId("latex-live").uncheck();
  pass("实时预览载入损坏 PDF 时保留上次画面，缩放后页面未白屏且无未捕获异常");

  // 8. 重启后仍用显式选择的编译入口；信任仍在，撤销后再次拒绝。
  await page.getByTestId("latex-tree").click();
  await fileItem(page, alternateMain).click();
  await waitForEditorContent(page, article("Another entry"));
  assert.match(await compileButton.getAttribute("title"), /main\.tex/u);
  await page.getByTestId("latex-set-main").click();
  await compileButton
    .and(page.getByTitle("完整编译 " + alternateMain))
    .waitFor();
  const alternatePdf = path.join(path.dirname(pdf), "manuscript.pdf");
  assert.equal(await exists(alternatePdf), false);
  await setMain("%FAKE-FAIL\n");
  page = await restart();
  const persistedCompile = page
    .getByTestId("latex-compile")
    .and(page.getByTitle("完整编译 " + alternateMain));
  await persistedCompile.waitFor();
  await page.waitForFunction(
    () =>
      !document.querySelector('[data-testid="latex-trust-banner"]') &&
      !document.querySelector('[data-testid="latex-compile"]')?.disabled,
  );
  await persistedCompile.click();
  await page
    .locator('[data-testid="latex-compile-status"][data-status="succeeded"]')
    .waitFor();
  assert.match(await readFile(alternatePdf, "utf8"), /^%PDF/u);
  pass("显式设置另一主文件，重启应用后编译该文件并生成对应 PDF");
  const revoked = await page.evaluate(
    (id) =>
      window.wordhub.invoke("latex.setTrust", {
        projectId: id,
        trusted: false,
      }),
    externalId,
  );
  assert.equal(revoked.trusted, false);
  assert.equal(
    (await compileViaIpc(page, externalId, alternateMain)).status,
    "untrusted",
  );
  pass("重启后信任保留；撤销信任后再次拒绝编译");

  // 9. 新建（空文件夹）的学术项目默认信任（空项目默认落在文稿模式，切到 LaTeX 查看空文件树）
  const freshId = await createProject(page, fresh, "academic");
  assert.notEqual(freshId, externalId);
  await page.getByTestId("academic-mode-latex").click();
  await page.getByTestId("latex-tree").click();
  const freshTree = page.getByRole("complementary", { name: "LaTeX 文件树" });
  await freshTree.getByText("项目中还没有可打开的 LaTeX 文件。").waitFor();
  const freshSource = article("New project");
  await writeFile(freshSourcePath, freshSource);
  await freshTree.getByRole("button", { name: "刷新" }).click();
  await waitForEditorContent(page, freshSource);
  await page.waitForFunction(
    () => !document.querySelector('[data-testid="latex-compile"]')?.disabled,
  );
  assert.equal(await page.getByTestId("latex-trust-banner").count(), 0);
  const freshTrust = await page.evaluate(
    (id) => window.wordhub.invoke("latex.trustStatus", { projectId: id }),
    freshId,
  );
  assert.equal(freshTrust.trusted, true);
  assert.equal(freshTrust.reason, "created");
  pass("在 WordHub 内新建（空文件夹）的学术项目默认信任，不显示横幅");

  await page.getByTestId("latex-compile").click();
  await page
    .locator('[data-testid="latex-compile-status"][data-status="succeeded"]')
    .waitFor();
  rendered = await renderedPageColor(page, [255, 0, 0]);
  assert.equal(await rendered.status.getAttribute("data-status"), "ready");
  const freshPreview = await readPdfViaIpc(page, freshId);
  assert.equal(freshPreview.status, "ready");
  assert.equal(freshPreview.mainFile, "main.tex");
  assert.equal(freshPreview.stale, false);
  await assert.rejects(readPdfViaIpc(page, externalId), /只能读取当前.*项目/u);
  pass("另一学术项目编译后只显示自己的红色 PDF，跨项目读取被拒绝");

  await page.getByTestId("project-card").click();
  await page
    .getByTestId("project-option")
    .filter({ hasText: path.basename(external) })
    .click();
  await page.getByTestId("academic-workspace").waitFor();
  await page.waitForFunction(
    (id) =>
      window.wordhub
        .invoke("workspace.getSnapshot", undefined)
        .then((snapshot) => snapshot.projectId === id),
    externalId,
  );
  rendered = await renderedPageColor(page, [255, 0, 0]);
  assert.equal(await rendered.status.getAttribute("data-status"), "stale");
  const restoredPreview = await readPdfViaIpc(page, externalId);
  assert.equal(restoredPreview.status, "ready");
  assert.equal(restoredPreview.stale, true);
  assert.equal(restoredPreview.mainFile, "manuscript.tex");
  await assert.rejects(readPdfViaIpc(page, freshId), /只能读取当前.*项目/u);
  pass("切回原项目恢复其过期预览，另一项目 ID 不能交叉读取");

  await page.getByTestId("project-card").click();
  await page
    .getByTestId("project-option")
    .filter({ hasText: path.basename(fresh) })
    .click();
  await page.getByTestId("academic-workspace").waitFor();
  await page.waitForFunction(
    (id) =>
      window.wordhub
        .invoke("workspace.getSnapshot", undefined)
        .then((snapshot) => snapshot.projectId === id),
    freshId,
  );

  // 10. 非测试模式下假引擎路径不生效
  await page.evaluate(
    (id) =>
      window.wordhub.invoke("latex.setTrust", { projectId: id, trusted: true }),
    freshId,
  );

  if ((await exists(localTectonic)) && (await exists(localTectonicCache))) {
    const realEngineDir = path.join(
      storageRoot,
      "engines",
      "tectonic",
      "0.17.0",
    );
    const realCacheDir = path.join(storageRoot, "engines", "tectonic-cache");
    const realExecutable = path.join(realEngineDir, "tectonic.exe");
    await mkdir(realEngineDir, { recursive: true });
    await cp(localTectonic, realExecutable);
    await cp(localTectonicCache, realCacheDir, {
      recursive: true,
      force: true,
    });
    await writeFile(
      path.join(realEngineDir, "installed.json"),
      JSON.stringify({
        version: "0.17.0",
        archiveSha256: "local-acceptance-fixture",
        executable: "tectonic.exe",
        executableBytes: (await stat(realExecutable)).size,
        installedAt: new Date().toISOString(),
      }),
    );
    page = await restart({ mock: false });
    await page.getByTestId("latex-compile").click();
    await page
      .locator('[data-testid="latex-compile-status"][data-status="succeeded"]')
      .waitFor({ timeout: 90000 });
    const realRendered = await renderedInkPages(page, 1);
    assert.ok(realRendered.dimensions[0].width > 0);
    assert.ok(realRendered.dimensions[0].height > 0);
    assert.equal(
      await page.getByTestId("latex-pdf-status").getAttribute("data-status"),
      "ready",
    );
    const realPreview = await readPdfViaIpc(page, freshId);
    assert.equal(realPreview.status, "ready");
    assert.equal(realPreview.stale, false);
    pass("本机 Tectonic 0.17.0 使用缓存编译并由 Electron 内 PDF.js 实际渲染");
  } else {
    page = await restart({ mock: false });
    const real = await compileViaIpc(page, freshId);
    assert.equal(real.status, "missing-tool");
    assert.equal(real.missingTool, "tectonic");
    assert.match(real.message ?? "", /尚未安装/u);
    pass("未开启 WORDHUB_MOCK 时忽略假引擎路径，提示尚未安装 Tectonic");
  }
} finally {
  await closeApp(app);
  await rm(temp, {
    recursive: true,
    force: true,
    maxRetries: 5,
    retryDelay: 400,
  });
}
