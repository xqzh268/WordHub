// 通过真实 Electron 界面验收 Slice 3（M7.4）：
// 1. 绑定现有 Word（.docx）模板、解析标题样式/页眉页脚/页边距/目录域与章节骨架
// 2. 学术分层纲领问答（按场景提问、联动代码仓与模板骨架、确认写入 5 份设定）
// 3. 按模板保样式导出新 .docx（匹配节原位填充、未匹配节追加、严禁覆盖原模板）
// 4. 重启恢复模板绑定，并支持清除模板
import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import JSZip from "jszip";
import { _electron } from "playwright";
import { closeApp } from "./lib/close-app.mjs";
import { electronBinary, mainArgs } from "./lib/electron-target.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const temp = await mkdtemp(path.join(os.tmpdir(), "wordhub-acad-tpl-"));
const storageRoot = path.join(temp, "appdata");
const repo = path.join(temp, "grad-repo");
const templatePath = path.join(temp, "school-thesis-template.docx");
const outPath = path.join(temp, "grad-thesis-exported.docx");
const W_NS = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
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

async function createTemplateDocx(filePath) {
  const zip = new JSZip();
  zip.file(
    "[Content_Types].xml",
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="rels" ContentType="application/vnd.openxmlformats-officedocument.relationships+xml"/>
  <Default Extension="xml" ContentType="application/xml"/>
  <Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>
  <Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/>
  <Override PartName="/word/header1.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.header+xml"/>
  <Override PartName="/word/footer1.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.footer+xml"/>
</Types>`,
  );
  zip.file(
    "_rels/.rels",
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>
</Relationships>`,
  );
  zip.file(
    "word/_rels/document.xml.rels",
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>
  <Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/header" Target="header1.xml"/>
  <Relationship Id="rId3" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/footer" Target="footer1.xml"/>
</Relationships>`,
  );
  zip.file(
    "word/styles.xml",
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:styles xmlns:w="${W_NS}">
  <w:style w:type="paragraph" w:default="1" w:styleId="BodyNormalZh"><w:name w:val="正文"/></w:style>
  <w:style w:type="paragraph" w:styleId="1"><w:name w:val="heading 1"/><w:pPr><w:outlineLvl w:val="0"/></w:pPr></w:style>
  <w:style w:type="paragraph" w:styleId="2"><w:name w:val="heading 2"/><w:pPr><w:outlineLvl w:val="1"/></w:pPr></w:style>
</w:styles>`,
  );
  zip.file(
    "word/header1.xml",
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:hdr xmlns:w="${W_NS}"><w:p><w:r><w:t>研究生学位论文盲审模板</w:t></w:r></w:p></w:hdr>`,
  );
  zip.file(
    "word/footer1.xml",
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:ftr xmlns:w="${W_NS}"><w:p><w:r><w:t>第 1 页</w:t></w:r></w:p></w:ftr>`,
  );
  zip.file(
    "word/document.xml",
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document xmlns:w="${W_NS}" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
  <w:body>
    <w:p><w:r><w:t>研究生学位论文封面</w:t></w:r></w:p>
    <w:p><w:pPr><w:sectPr><w:pgMar w:top="1440" w:right="1800" w:bottom="1440" w:left="1800"/></w:sectPr></w:pPr></w:p>
    <w:p><w:r><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:instrText xml:space="preserve"> TOC \\o "1-3" </w:instrText></w:r><w:r><w:fldChar w:fldCharType="separate"/></w:r><w:r><w:t>目录占位</w:t></w:r><w:r><w:fldChar w:fldCharType="end"/></w:r></w:p>
    <w:p><w:pPr><w:pStyle w:val="1"/></w:pPr><w:r><w:t>摘要</w:t></w:r></w:p>
    <w:p><w:pPr><w:pStyle w:val="BodyNormalZh"/></w:pPr><w:r><w:t>此处为中文摘要。</w:t></w:r></w:p>
    <w:p><w:pPr><w:pStyle w:val="1"/></w:pPr><w:r><w:t>第一章 绪论</w:t></w:r></w:p>
    <w:p><w:pPr><w:pStyle w:val="BodyNormalZh"/></w:pPr><w:r><w:t>绪论旧占位段落。</w:t></w:r></w:p>
    <w:sectPr>
      <w:headerReference w:type="default" r:id="rId2"/>
      <w:footerReference w:type="default" r:id="rId3"/>
      <w:pgMar w:top="1701" w:right="1588" w:bottom="1701" w:left="1588"/>
    </w:sectPr>
  </w:body>
</w:document>`,
  );
  const bytes = await zip.generateAsync({ type: "nodebuffer" });
  await writeFile(filePath, bytes);
  return bytes;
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

async function stubOpenDialog(selectedPath) {
  await app.evaluate(({ dialog }, target) => {
    dialog.showOpenDialog = async () => ({
      canceled: false,
      filePaths: [target],
    });
  }, selectedPath);
}

async function stubSaveDialog(savePath) {
  await app.evaluate(({ dialog }, target) => {
    dialog.showSaveDialog = async () => ({
      canceled: false,
      filePath: target,
    });
  }, savePath);
}

try {
  await mkdir(path.join(repo, "src"), { recursive: true });
  await mkdir(path.join(repo, "manuscript"), { recursive: true });
  await writeFile(
    path.join(repo, "src", "collab.py"),
    "class ResearchCoordinator:\n    pass\n",
    "utf8",
  );
  const originalTemplateBytes = await createTemplateDocx(templatePath);

  let page = await launch();

  // 1. 打开代码仓并绑定 Word 模板
  await stubOpenDialog(repo);
  await page.getByTestId("new-project").click();
  const dialog = page.getByTestId("new-project-dialog");
  await dialog.getByTestId("new-project-kind").selectOption("academic");
  await dialog.getByTestId("new-project-choose-folder").click();
  await page.getByTestId("academic-workspace").waitFor();

  const snapshot = await page.evaluate(() =>
    window.wordhub.invoke("workspace.getSnapshot", undefined),
  );
  const projectId = snapshot.projectId;
  assert.ok(projectId);

  await page.getByTestId("academic-sources-toggle").click();
  const sourcesPanel = page.getByTestId("academic-sources-panel");
  await sourcesPanel.getByTestId("academic-template-section").waitFor();

  await stubOpenDialog(templatePath);
  await sourcesPanel.getByTestId("academic-choose-template").click();
  await sourcesPanel
    .getByTestId("academic-template-name")
    .filter({ hasText: "school-thesis-template.docx" })
    .waitFor();
  const summaryEl = sourcesPanel.getByTestId("academic-template-summary");
  await summaryEl.getByText(/页眉 1 \/ 页脚 1/u).waitFor();
  await summaryEl.getByText(/含目录域/u).waitFor();
  await summaryEl.getByText(/第一章 绪论/u).waitFor();

  const savedCfg = JSON.parse(await readFile(academicConfigPath(repo), "utf8"));
  assert.equal(savedCfg.templatePath, path.resolve(templatePath));
  await sourcesPanel.getByTestId("academic-sources-close").click();
  console.log(
    "PASS  学术项目成功绑定 Word 模板并解析样式、页眉页脚、目录域与骨架",
  );

  // 2. 学术分层纲领问答：识别首句题目、完成问答并生成联动代码仓与模板骨架的设定草稿
  await page
    .getByTestId("composer-input")
    .fill("帮我规划毕业论文大纲，题目是基于多智能体的科研协作系统");
  await page.getByTestId("send").click();

  const activeQuestion = page.locator(".question-card:not(.resolved)");
  await activeQuestion
    .getByText(/学位论文拟解决的核心科学或工程问题/u)
    .waitFor();
  assert.equal(
    await page
      .locator(".question-card")
      .getByText(/主角是谁/u)
      .count(),
    0,
  );
  await activeQuestion
    .locator("textarea")
    .fill("现有单模型方案无法准确理解代码仓并保持学校模板排版样式");
  await activeQuestion.getByRole("button", { name: "继续" }).click();

  await activeQuestion.getByText(/核心研究方法/u).waitFor();
  await activeQuestion
    .locator("textarea")
    .fill("提出只读工作区检索与 OOXML 保样式模板回填引擎");
  await activeQuestion.getByRole("button", { name: "继续" }).click();

  for (const pattern of [
    /当前已有哪几类可引用材料/u,
    /希望采用怎样的章节体例或篇幅要求/u,
    /必须统一的专有名词/u,
    /特定格式与语体规范要求/u,
    /尚未完成实验或尚待补充数据的边界条件/u,
  ]) {
    await activeQuestion.getByText(pattern).waitFor();
    await activeQuestion.getByRole("button", { name: "跳过" }).click();
  }

  const draftCard = page.getByTestId("draft-card");
  await draftCard.waitFor();
  await draftCard.getByText("术语与符号表").waitFor();
  await draftCard.getByText("src/collab.py").waitFor();
  await draftCard.getByText("第一章 绪论").waitFor();

  await activeQuestion.getByRole("button", { name: "确认并写入" }).click();
  await page
    .getByText(/大纲、研究设定、术语与符号表、写作规范和写作计划已写入项目/u)
    .waitFor();

  for (const file of [
    "outline.md",
    "setting.md",
    "terminology.md",
    "style.md",
    "evidence-ledger.md",
    "writing-plan.json",
  ]) {
    const content = await readFile(
      path.join(repo, ".wordhub", "bible", file),
      "utf8",
    );
    assert.ok(content.length > 0, `${file} 应已落盘`);
  }
  console.log(
    "PASS  学术分层纲领问答联动代码仓与模板骨架，确认后写入 5 份设定",
  );

  // 3. 写入两章学术文稿，验证严禁覆盖原模板 & 保样式回填导出新文件
  await writeFile(
    path.join(repo, "manuscript", "第01章.md"),
    [
      "# 第一章 绪论",
      "",
      "本文系统设计见表1。",
      "",
      "| 模块 | 作用 |",
      "| --- | --- |",
      "| ResearchCoordinator | 只读源码调研 |",
    ].join("\n"),
    "utf8",
  );
  await writeFile(
    path.join(repo, "manuscript", "第02章.md"),
    "# 第二章 系统设计与实验分析\n\n本节补充系统完整实现与对比指标。\n",
    "utf8",
  );
  await pollUntil(
    () =>
      page.evaluate(async (id) => {
        const list = await window.wordhub.invoke("chapter.list", {
          projectId: id,
        });
        return list.chapters.length === 2;
      }, projectId),
    "two academic chapters detected",
  );
  await pollUntil(
    () => page.getByTestId("export-open").isEnabled(),
    "export button enabled",
  );

  await page.getByTestId("export-open").click();
  const exportPanel = page.getByTestId("export-panel");
  await exportPanel.waitFor();
  await exportPanel.getByLabel("导出范围").selectOption("book");
  assert.equal(
    await exportPanel.getByTestId("export-use-template").isChecked(),
    true,
  );

  // 若保存路径指向原模板文件，必须被拒绝
  await stubSaveDialog(templatePath);
  await exportPanel.getByTestId("export-run").click();
  await exportPanel
    .getByTestId("export-message")
    .filter({ hasText: /不能与原 Word 模板相同/u })
    .waitFor();

  // 导出到新文件，校验内容、样式保留与原模板零修改
  await stubSaveDialog(outPath);
  await exportPanel.getByTestId("export-run").click();
  await exportPanel
    .locator('[data-testid="export-message"].ok')
    .filter({ hasText: /匹配模板 1 节，追加 1 节/u })
    .waitFor();

  assert.deepEqual(await readFile(templatePath), originalTemplateBytes);
  const exportedZip = await JSZip.loadAsync(await readFile(outPath));
  const exportedDoc = await exportedZip
    .file("word/document.xml")
    ?.async("string");
  assert.ok(exportedDoc);
  assert.ok(exportedDoc.includes("研究生学位论文封面"));
  assert.ok(exportedDoc.includes("此处为中文摘要"));
  assert.ok(!exportedDoc.includes("绪论旧占位段落"));
  assert.ok(exportedDoc.includes("ResearchCoordinator"));
  assert.ok(exportedDoc.includes("第二章 系统设计与实验分析"));
  assert.ok(exportedDoc.includes('w:dirty="true"'));
  assert.ok(exportedDoc.includes('w:top="1701"'));
  assert.ok(
    (await exportedZip.file("word/header1.xml")?.async("string"))?.includes(
      "研究生学位论文盲审模板",
    ),
  );
  assert.ok(
    (await exportedZip.file("word/settings.xml")?.async("string"))?.includes(
      "updateFields",
    ),
  );
  console.log("PASS  按模板保样式导出新 Word 文件并拒绝覆盖原模板");

  // 4. 重启后保留模板绑定，并可清除模板
  page = await restart();
  await page.getByTestId("academic-workspace").waitFor();
  await page.getByTestId("academic-sources-toggle").click();
  const restartedPanel = page.getByTestId("academic-sources-panel");
  await restartedPanel
    .getByTestId("academic-template-name")
    .filter({ hasText: "school-thesis-template.docx" })
    .waitFor();

  await restartedPanel.getByTestId("academic-clear-template").click();
  await pollUntil(
    () =>
      page.evaluate(
        async (id) =>
          !(
            await window.wordhub.invoke("academic.getConfig", { projectId: id })
          )?.templatePath,
        projectId,
      ),
    "templatePath cleared",
  );
  const clearedCfg = JSON.parse(
    await readFile(academicConfigPath(repo), "utf8"),
  );
  assert.equal(clearedCfg.templatePath, undefined);
  console.log("PASS  重启后模板配置持久保留，并可清除模板绑定");
} finally {
  await closeApp(app);
  await rm(temp, {
    recursive: true,
    force: true,
    maxRetries: 5,
    retryDelay: 400,
  });
}
