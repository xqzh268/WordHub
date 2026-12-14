// 本地模拟模型 + 已缓存的真实 Tectonic，隔离用户数据。
import assert from "node:assert/strict";
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { _electron } from "playwright";
import { closeApp } from "./lib/close-app.mjs";
import { electronBinary, mainArgs } from "./lib/electron-target.mjs";

const root = process.cwd();
const temp = await mkdtemp(path.join(os.tmpdir(), "wordhub-sum-"));
const paper = path.join(temp, "sum-test");
const data = path.join(temp, "appdata");
const chapter = path.join(paper, "chapters", "example.tex");
const artifacts = path.join(root, "artifacts", "academic-sum");
const target = path.join(artifacts, "example.pdf");
const engine = path.join(root, "artifacts", "tectonic-spike");
await mkdir(artifacts, { recursive: true });
await mkdir(path.dirname(chapter), { recursive: true });
await writeFile(chapter, "% draft\n");
await writeFile(
  path.join(paper, "main.tex"),
  "\\documentclass[UTF8,fontset=fandol]{ctexart}\n\\begin{document}\n\\input{chapters/example.tex}\n\\end{document}\n",
);
const sum = (a, b) => a + b;
await writeFile(path.join(paper, "sum.js"), "const sum = " + sum.toString());
await writeFile(
  path.join(paper, "result.csv"),
  "a,b,result\n2,3," + sum(2, 3) + "\n",
);
await cp(
  path.join(engine, "cache-gbt2025-cold"),
  path.join(data, "engines", "tectonic-cache"),
  { recursive: true },
);
const { ELECTRON_RUN_AS_NODE, ...env } = process.env;
const app = await _electron.launch({
  executablePath: electronBinary,
  args: [...mainArgs(root), "--user-data-dir=" + data],
  cwd: root,
  env: {
    ...env,
    WORDHUB_MOCK: "1",
    WORDHUB_TECTONIC_PATH: path.join(engine, "engine", "tectonic.exe"),
  },
});
const page = await app.firstWindow();
page.setDefaultTimeout(20000);
const ui = (id) => page.getByTestId(id);
try {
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
  await ui("composer-input").fill(
    "【求和流程自检】起草第一章 chapters/example.tex，核对 sum.js 和 result.csv。",
  );
  await ui("send").click();
  const approve = page
    .locator(".approval:not(.resolved) .btn-primary:visible")
    .first();
  await approve.waitFor();
  assert.equal(await readFile(chapter, "utf8"), "% draft\n");
  await approve.click();
  await page.waitForFunction(() =>
    document
      .querySelector('[data-testid="worker-status"]')
      ?.textContent?.includes("待命"),
  );
  assert.match(await readFile(chapter, "utf8"), /实测结果为 \$5\$/u);
  console.log("PASS 核对源码与结果，审批后写入章节");
  await ui("latex-compile").click();
  await page
    .locator('[data-testid="latex-compile-status"][data-status="succeeded"]')
    .waitFor({ timeout: 90000 });
  await page.waitForFunction(() => {
    const c = document.querySelector(
      '[data-testid="latex-pdf-preview"] canvas',
    );
    return (
      c?.width &&
      c
        .getContext("2d")
        .getImageData(0, 0, c.width, c.height)
        .data.some((v, i) => i % 4 === 0 && v < 100)
    );
  });
  await ui("latex-export-pdf").click();
  await page.getByText(/PDF 已导出/u).waitFor();
  const preview = () =>
    page.evaluate(async () => {
      const { projectId } = await window.wordhub.invoke(
        "workspace.getSnapshot",
      );
      return window.wordhub.invoke("latex.readPdf", { projectId });
    });
  const pdf = await preview();
  assert.equal(pdf.stale, false);
  assert.deepEqual(await readFile(target), Buffer.from(pdf.data));
  await page.screenshot({ path: path.join(artifacts, "preview.png") });
  await writeFile(chapter, "% external edit\n");
  assert.equal((await preview()).stale, true);
  console.log("PASS 真实编译、预览、导出字节一致，外部修改标记过期");
} catch (error) {
  console.log((await page.locator("body").innerText()).slice(-1300));
  await page.screenshot({ path: path.join(artifacts, "error.png") });
  throw error;
} finally {
  await closeApp(app);
  await rm(temp, { recursive: true, force: true });
}
