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
  await page.getByLabel("仅使用本地缓存").check();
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
