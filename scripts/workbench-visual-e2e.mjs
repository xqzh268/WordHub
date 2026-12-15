// Local visual acceptance with a temporary novel, a reference and an isolated profile.
import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { _electron } from "playwright";
import { closeApp } from "./lib/close-app.mjs";
import { electronBinary, mainArgs } from "./lib/electron-target.mjs";
const root = process.cwd();
const temp = await mkdtemp(path.join(os.tmpdir(), "wordhub-visual-"));
const output = path.join(root, "artifacts", "workbench");
const project = path.join(temp, "江南旧事");
const book = path.join(temp, "渡口手记.txt");
const { ELECTRON_RUN_AS_NODE, WORDHUB_DEMO, ...env } = process.env;
let app;
try {
  await mkdir(project);
  await mkdir(output, { recursive: true });
  await writeFile(
    book,
    "第一章 春水\n清明前后，河面上渐渐有了雾。撑船的人把竹篙往岸边一搭，唤醒了还在打盹的老狗。\n隔岸的茶铺刚刚开门。",
  );
  app = await _electron.launch({
    executablePath: electronBinary,
    args: [...mainArgs(root), "--user-data-dir=" + path.join(temp, "profile")],
    cwd: root,
    env: { ...env, WORDHUB_MOCK: "1" },
  });
  const page = await app.firstWindow();
  page.setDefaultTimeout(10000);
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  const ui = (id) => page.getByTestId(id);
  const resize = (width) =>
    app.evaluate(
      ({ BrowserWindow }, w) =>
        BrowserWindow.getAllWindows()[0].setContentSize(w, 780),
      width,
    );
  const shot = async (name) => {
    await page.mouse.move(2, 2);
    await page.waitForTimeout(480);
    await page.evaluate(() => document.fonts.ready);
    await page.screenshot({
      path: path.join(output, name + ".png"),
      scale: "css",
    });
    const overflow = await page.evaluate(() =>
      [
        ...document.querySelectorAll(
          ".stage,.page,.settings-inner,[role=tabpanel],.provider-main,.project-kind-dialog,.agent-form,.shelf-main,.reader-main,.graph,.paper-bar,.composer-bar",
        ),
      ]
        .filter((el) => el.scrollWidth > el.clientWidth + 2)
        .map((el) => el.className),
    );
    assert.deepEqual(overflow, [], name);
    console.log("PASS", name);
  };
  const choose = (file) =>
    app.evaluate(({ dialog }, file) => {
      dialog.showOpenDialog = async () => ({
        canceled: false,
        filePaths: [file],
      });
    }, file);
  await page.waitForFunction(
    async () =>
      (await window.wordhub?.invoke("workspace.getSnapshot"))?.worker ===
      "ready",
  );
  await resize(1280);
  await choose(project);
  await ui("new-project").click();
  await shot("project");
  await ui("new-project-choose-folder").click();
  await ui("project-card").filter({ hasText: "江南旧事" }).waitFor();
  await shot("novel");
  await ui("agent-new").click();
  await ui("agent-form").waitFor();
  await shot("agent");
  assert.ok(
    await ui("agent-save").evaluate(
      (el) => el.getBoundingClientRect().bottom <= window.innerHeight,
    ),
  );

  await ui("agent-form").getByText("取消", { exact: true }).click();
  await ui("rail-references").click();
  await ui("ref-empty").waitFor();
  await shot("library");
  await choose(book);
  await ui("ref-import").click();
  await page.locator(".book-open").first().click();
  await page.locator(".refs-text").waitFor();
  await shot("reader");
  await ui("reader-back").click();
  await shot("shelf");
  await ui("rail-graph").click();
  await ui("graph-empty").waitFor();
  await shot("graph");
  await ui("rail-settings").click();
  await ui("provider-settings").waitFor();
  await shot("models");
  await resize(1080);
  await ui("settings-tab-models").focus();
  await page.keyboard.press("ArrowDown");
  await ui("latex-engine").waitFor();
  await shot("writing");
  await ui("settings-tab-appearance").click();
  await ui("theme-dark").click();
  await shot("appearance-dark");
  await ui("settings-tab-models").click();
  await shot("models-dark");
  await ui("provider-add-btn").click();
  await shot("add-provider-dark");
  for (const view of ["references", "graph", "workspace"]) {
    await ui("rail-" + view).click();
    await shot(view + "-dark");
  }
  assert.deepEqual(errors, []);
} finally {
  if (app) await closeApp(app);
  await rm(temp, {
    recursive: true,
    force: true,
    maxRetries: 5,
    retryDelay: 400,
  });
}
