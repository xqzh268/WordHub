// Pass a USTC sample directory. Compile a clean copy with local Tectonic and a separate profile.
import assert from "node:assert/strict";
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { _electron } from "playwright";
import { closeApp } from "./lib/close-app.mjs";
import { electronBinary, mainArgs } from "./lib/electron-target.mjs";

const root = process.cwd();
const source = process.argv[2];
assert.ok(source, "请传入 USTC 示例工作副本路径");
const temp = await mkdtemp(path.join(os.tmpdir(), "wordhub-ustc-"));
const paper = path.join(temp, "论文模板");
const profile = path.join(temp, "appdata");
const output = path.join(root, "artifacts", "ustc-acceptance");
const engine = path.join(root, "artifacts", "tectonic-spike");
const target = path.join(output, "ustc-example.pdf");
let app;
try {
  await mkdir(output, { recursive: true });
  await cp(source, paper, {
    recursive: true,
    filter: (p) => ![".wordhub", "main.pdf", ".git"].includes(path.basename(p)),
  });
  await cp(
    path.join(engine, "cache-ustc-cold"),
    path.join(profile, "engines", "tectonic-cache"),
    { recursive: true },
  );
  const { ELECTRON_RUN_AS_NODE, ...env } = process.env;
  app = await _electron.launch({
    executablePath: electronBinary,
    args: [...mainArgs(root), "--user-data-dir=" + profile],
    cwd: root,
    env: {
      ...env,
      WORDHUB_MOCK: "1",
      WORDHUB_TECTONIC_PATH: path.join(engine, "engine", "tectonic.exe"),
    },
  });
  const page = await app.firstWindow();
  page.setDefaultTimeout(30000);
  const ui = (id) => page.getByTestId(id);
  await page.waitForFunction(
    async () =>
      (await window.wordhub?.invoke("workspace.getSnapshot"))?.worker ===
      "ready",
  );
  await app.evaluate(
    ({ dialog }, [paper, target]) => {
      dialog.showOpenDialog = async () => ({
        canceled: false,
        filePaths: [paper],
      });
      dialog.showSaveDialog = async () => ({
        canceled: false,
        filePath: target,
      });
    },
    [paper, target],
  );
  await ui("new-project").click();
  await ui("new-project-kind").selectOption("academic");
  await ui("new-project-choose-folder").click();
  await ui("latex-trust-button").click();
  await page.getByLabel("编译选项").click();
  await page.getByLabel("仅使用本地缓存").check();
  await page.keyboard.press("Escape");
  await ui("latex-compile").click();
  await page
    .locator(
      '[data-testid="latex-compile-status"]:is([data-status="succeeded"],[data-status="failed"],[data-status="offline-cache-miss"])',
    )
    .waitFor({ timeout: 120000 });
  console.log(await ui("latex-compile-status").innerText());
  assert.equal(
    await ui("latex-compile-status").getAttribute("data-status"),
    "succeeded",
  );
  await page.waitForFunction(() => {
    const c = document.querySelector(
      '[data-testid="latex-pdf-preview"] canvas',
    );
    return (
      c?.height > 400 &&
      c
        .getContext("2d")
        .getImageData(0, 0, c.width, c.height)
        .data.some(
          (v, i, pixels) =>
            i % 4 === 0 &&
            i > pixels.length / 2 &&
            v < 100 &&
            pixels[i + 3] === 255,
        )
    );
  });
  const cover = await page
    .locator('[data-testid="latex-pdf-preview"] canvas')
    .first()
    .evaluate((canvas) => canvas.toDataURL().split(",")[1]);
  await writeFile(path.join(output, "cover.png"), Buffer.from(cover, "base64"));
  await page.screenshot({ path: path.join(output, "collaboration.png") });
  const layout = ui("latex-layout");
  await layout.selectOption("read");
  await ui("latex-workspace").waitFor({ state: "hidden" });
  await page.getByLabel("下一页").click();
  await page
    .locator(".latex-pdf-page-count")
    .filter({ hasText: /^2 / })
    .waitFor();
  await ui("sync-pdf-surface").evaluate(
    (host) => (host.scrollTop = host.children[3].offsetTop),
  );
  await page
    .locator(".latex-pdf-page-count")
    .filter({ hasText: /^4 / })
    .waitFor();
  await ui("sync-pdf-surface").evaluate((host) => (host.scrollTop = 0));
  await layout.selectOption("review");
  await ui("composer-input").waitFor();
  await ui("latex-workspace").waitFor({ state: "hidden" });
  await layout.selectOption("edit");
  await ui("latex-pdf-preview").waitFor({ state: "hidden" });
  await ui("latex-editor").waitFor();
  await layout.selectOption("collaborate");
  await ui("latex-compile-status").click();
  await page.locator(".latex-drawer pre").waitFor();
  await page.getByLabel("关闭面板", { exact: true }).click();
  await layout.selectOption("focus");
  await page.reload();
  await ui("latex-layout").waitFor();
  assert.equal(await ui("latex-layout").inputValue(), "focus");
  await ui("latex-layout").selectOption("collaborate");
  await ui("latex-export-pdf").click();
  await page.getByText(/PDF 已导出/u).waitFor();
  const pdf = await page.evaluate(async () => {
    const { projectId } = await window.wordhub.invoke("workspace.getSnapshot");
    return window.wordhub.invoke("latex.readPdf", { projectId });
  });
  assert.equal(pdf.stale, false);
  assert.deepEqual(await readFile(target), Buffer.from(pdf.data));
  const build = path.join(paper, ".wordhub", "build", "latex");
  const log = await readFile(path.join(build, "main.log"), "utf8");
  assert.doesNotMatch(
    log,
    /undefined control sequence|undefined (references|citations)|(?:Citation|Reference) .+ undefined|Missing character:/iu,
  );
  const bbl = await readFile(path.join(build, "main.bbl"), "utf8");
  const items = bbl.match(/\\bibitem/gu)?.length;
  assert.ok(items > 0);
  const original = await readFile(path.join(paper, "main.tex"), "utf8");
  const editor = page.locator(".cm-content").first();
  await ui("latex-live").check();
  await editor.click();
  await page.keyboard.press("Control+a");
  await page.keyboard.insertText(
    original.replace(
      "\\maketitle",
      "\\noindent {\\color{red}WordHub Preview Test\\rule{2cm}{1cm}}\\clearpage\n\\maketitle",
    ),
  );
  await page.keyboard.press("Control+Home");
  await page
    .locator('[data-testid="latex-compile-status"][data-status="running"]')
    .waitFor();
  await page.waitForTimeout(1000);
  console.log(await ui("latex-compile-status").innerText());
  await page
    .locator(
      '[data-testid="latex-compile-status"]:not([data-status="running"])',
    )
    .waitFor({ timeout: 90000 });
  console.log(
    await ui("latex-panel")
      .innerText()
      .then((t) => t.slice(0, 350)),
  );
  await page.waitForTimeout(1200);
  console.log(await ui("latex-pdf-preview").innerText());
  await page.screenshot({ path: path.join(output, "live.png") });
  await page
    .getByText(/草稿预览/u)
    .first()
    .waitFor();
  await page.waitForFunction(() => {
    const c = document.querySelector(
      '[data-testid="latex-pdf-preview"] canvas',
    );
    if (!c?.height || !c.width) return false;
    const pixels = c
      .getContext("2d")
      .getImageData(0, 0, c.width, c.height).data;
    return pixels.some(
      (v, i) =>
        i % 4 === 0 &&
        v > 200 &&
        pixels[i + 1] < 50 &&
        pixels[i + 2] < 50 &&
        pixels[i + 3] === 255,
    );
  });
  await page.screenshot({ path: path.join(output, "live.png") });
  assert.equal(await ui("latex-export-pdf").isDisabled(), true);
  console.log(
    "canvas",
    await page.locator(".latex-pdf-preview canvas").first().boundingBox(),
  );
  const sourceBox = await page
    .locator(".latex-workspace")
    .first()
    .boundingBox();
  const previewBox = await ui("latex-pdf-preview").boundingBox();
  assert.ok(
    previewBox.x >= sourceBox.x + sourceBox.width - 1,
    JSON.stringify({ sourceBox, previewBox }),
  );
  assert.equal(await readFile(path.join(paper, "main.tex"), "utf8"), original);
  assert.deepEqual(
    await readFile(path.join(build, "main.pdf")),
    Buffer.from(pdf.data),
  );
  console.log("PASS 草稿自动更新画布，不覆盖源码和完整 PDF");
  await ui("latex-layout").selectOption("focus");
  await ui("latex-tree").click();
  await ui("composer-input").waitFor({ state: "hidden", timeout: 3000 });
  await page
    .locator(".latex-file-item")
    .filter({ hasText: "1-introduction.tex" })
    .click();

  await page
    .locator('[data-testid="latex-compile-status"][data-status="running"]')
    .waitFor();
  await page
    .locator(
      '[data-testid="latex-compile-status"]:not([data-status="running"])',
    )
    .waitFor({ timeout: 30000 });
  console.log((await ui("latex-panel").innerText()).slice(0, 250));
  await page.waitForTimeout(800);
  await page.screenshot({ path: path.join(output, "chapter.png") });
  await page
    .getByText(/本章草稿/u)
    .first()
    .waitFor({ timeout: 3000 });
  const focusedWidth = (await ui("latex-pdf-preview").boundingBox()).width;
  console.log("PDF width", previewBox.width, focusedWidth);
  assert.ok(focusedWidth > previewBox.width * 1.35);
  await editor.click();
  await page.keyboard.press("Control+Home");
  for (let i = 0; i < 4; i++) await page.keyboard.press("ArrowDown");
  await page.keyboard.press("Home");
  await page.evaluate(() => {
    const latencies = [];
    window.previewTiming = latencies;
    document.addEventListener(
      "beforeinput",
      (event) => {
        if (!event.data) return;
        const start = performance.now();
        const probe = () => {
          const el = document.querySelector('[data-testid="instant-preview"]');
          if (
            el?.textContent.includes(event.data) &&
            el.getBoundingClientRect().width > 0
          ) {
            requestAnimationFrame(() =>
              latencies.push(performance.now() - start),
            );
          } else if (performance.now() - start < 1000)
            requestAnimationFrame(probe);
        };
        requestAnimationFrame(probe);
      },
      true,
    );
  });
  for (const ch of "即时预览") {
    await page.keyboard.insertText(ch);
    await page.waitForTimeout(65);
  }
  const instant = ui("instant-preview");
  await instant.waitFor({ timeout: 1500 });
  await page.waitForFunction(
    () => window.previewTiming.length >= 4,
    undefined,
    { timeout: 1500 },
  );
  const samples = await page.evaluate(() => window.previewTiming);
  console.log(
    "input to next frame ms",
    samples,
    await instant.getAttribute("class"),
  );
  assert.equal(samples.length, 4);
  assert.ok(samples.every((ms) => ms < 150));
  assert.equal(await instant.getAttribute("class"), "instant-inline");
  assert.match(await instant.innerText(), /即时预览研究生学位论文质量/u);
  await page.screenshot({ path: path.join(output, "instant.png") });
  await page
    .locator('[data-testid="latex-compile-status"][data-status="running"]')
    .waitFor();
  await page.keyboard.insertText("$E=mc^2$");
  await instant.locator("math").waitFor({ timeout: 1500 });
  await page.screenshot({ path: path.join(output, "instant-math.png") });
  await page.keyboard.insertText("跨行测试".repeat(15));
  await page.locator(".instant-excerpt").waitFor({ timeout: 1500 });

  await page.keyboard.press("Control+Home");
  const begin = Date.now();
  await page.keyboard.insertText(
    "\\noindent {\\color{red}\\rule{25mm}{10mm}}\\clearpage\n",
  );
  await page.waitForFunction(() => {
    const canvas = document.querySelector(".latex-pdf-preview canvas");
    if (!canvas) return false;
    return canvas
      .getContext("2d")
      .getImageData(0, 0, canvas.width, canvas.height)
      .data.some(
        (v, i, a) => i % 4 === 0 && v > 200 && a[i + 1] < 50 && a[i + 2] < 50,
      );
  });
  await instant.waitFor({ state: "detached", timeout: 2000 });
  console.log(
    "edit to pixels",
    Date.now() - begin,
    await ui("latex-compile-status").innerText(),
  );
  await ui("latex-layout").selectOption("collaborate");
  await ui("composer-input").waitFor();
  console.log(
    "PASS",
    log.match(/Output written on .+/u)?.[0],
    items,
    "references",
    target,
  );
} finally {
  if (app) await closeApp(app);
  await rm(temp, { recursive: true, force: true });
}
