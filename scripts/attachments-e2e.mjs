// 对话附件与多模态预览的端到端检查（mock 后台）：
// 选择/拖入附件 → 输入区缩略与移除 → 仅附件消息 → 发送后图片/文件卡片 →
// 图片缩放、文本、PDF 画布、DOCX 正文预览 → 重启应用后从磁盘恢复附件与预览。
// 用法：npm run build:desktop && node scripts/attachments-e2e.mjs
import fs from "node:fs";
import fsp from "node:fs/promises";
import JSZip from "jszip";
import { electronBinary, mainArgs } from "./lib/electron-target.mjs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { _electron } from "playwright";
import { closeApp } from "./lib/close-app.mjs";

const { ELECTRON_RUN_AS_NODE, DEEPSEEK_API_KEY, ...baseEnv } = process.env;
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "wordhub-attachments-e2e-"));
const userData = path.join(tmp, "appdata");
const folder = path.join(tmp, "写作", "附件测试");
const fixtures = path.join(tmp, "fixtures");
fs.mkdirSync(folder, { recursive: true });
fs.mkdirSync(fixtures, { recursive: true });

const PNG_1X1 = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Y9ZbQAAAABJRU5ErkJggg==",
  "base64",
);
const imagePath = path.join(fixtures, "截图.png");
const markdownPath = path.join(fixtures, "说明.md");
const pdfPath = path.join(fixtures, "论文.pdf");
const docxPath = path.join(fixtures, "初稿.docx");
fs.writeFileSync(imagePath, PNG_1X1);
fs.writeFileSync(markdownPath, "# 实验记录\n\n对照组准确率 91.2%。\n", "utf8");

function minimalPdf(text) {
  const stream = `BT /F1 18 Tf 30 100 Td (${text}) Tj ET`;
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 320 200] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>",
    `<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`,
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
  ];
  let pdf = "%PDF-1.4\n";
  const offsets = [];
  objects.forEach((body, index) => {
    offsets.push(pdf.length);
    pdf += `${index + 1} 0 obj\n${body}\nendobj\n`;
  });
  const xref = pdf.length;
  pdf += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  pdf += offsets
    .map((offset) => `${String(offset).padStart(10, "0")} 00000 n \n`)
    .join("");
  pdf += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(pdf, "latin1");
}
fs.writeFileSync(pdfPath, minimalPdf("Hello WordHub PDF"));

async function writeMinimalDocx(filePath) {
  const zip = new JSZip();
  zip.file(
    "[Content_Types].xml",
    '<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>',
  );
  zip
    .folder("word")
    ?.file(
      "document.xml",
      '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>DOCX 初稿：实验组召回率 88.5%。</w:t></w:r></w:p></w:body></w:document>',
    );
  fs.writeFileSync(filePath, await zip.generateAsync({ type: "nodebuffer" }));
}
await writeMinimalDocx(docxPath);

const findings = [];
const check = (name, passed, detail = "") => {
  findings.push({ name, passed, detail });
  console.log(
    `${passed ? "PASS" : "FAIL"}  ${name}${detail ? `  —  ${detail}` : ""}`,
  );
  return passed;
};

const launch = () =>
  _electron.launch({
    executablePath: electronBinary,
    args: [...mainArgs(root), `--user-data-dir=${userData}`],
    cwd: root,
    env: { ...baseEnv, WORDHUB_MOCK: "1", WORDHUB_WORKSPACE_ROOT: root },
  });

let app;
try {
  app = await launch();
  let page = await app.firstWindow();
  const pageErrors = [];
  page.on("pageerror", (error) => pageErrors.push(error.message));
  await page.waitForSelector(".app");
  await page.waitForFunction(
    () =>
      document
        .querySelector('[data-testid="worker-status"]')
        ?.textContent?.includes("待命"),
    null,
    { timeout: 20000 },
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

  const waitIdle = async (timeout = 30000) => {
    await page.waitForFunction(
      () =>
        document
          .querySelector('[data-testid="worker-status"]')
          ?.textContent?.includes("待命") &&
        !document.querySelector('[data-testid="stop"]'),
      null,
      { timeout },
    );
  };
  const attachmentChips = () =>
    page.locator('[data-testid="composer-attachment"]').count();

  // 通过隐藏 file input 添加四个附件
  await page
    .locator('[data-testid="attachment-input"]')
    .setInputFiles([imagePath, markdownPath, pdfPath, docxPath]);
  await page.waitForFunction(
    () =>
      document.querySelectorAll('[data-testid="composer-attachment"]')
        .length === 4,
    null,
    { timeout: 10000 },
  );
  await page.waitForSelector('[data-testid="composer-uploading"]', {
    state: "detached",
    timeout: 10000,
  });
  const chipNames = await page
    .locator(".composer-attachment-name")
    .allInnerTexts();
  check(
    "输入区显示四个附件与图片缩略图",
    chipNames.join("|") === "截图.png|说明.md|论文.pdf|初稿.docx" &&
      (await page.locator(".composer-attachment.is-image img").count()) === 1,
    chipNames.join(" | "),
  );

  // 移除后可重新添加
  await page.getByRole("button", { name: "移除附件 初稿.docx" }).click();
  await page.waitForFunction(
    () =>
      document.querySelectorAll('[data-testid="composer-attachment"]')
        .length === 3,
    null,
    { timeout: 5000 },
  );
  await page
    .locator('[data-testid="attachment-input"]')
    .setInputFiles([docxPath]);
  await page.waitForFunction(
    () =>
      document.querySelectorAll('[data-testid="composer-attachment"]')
        .length === 4,
    null,
    { timeout: 10000 },
  );
  check("移除输入区附件后可重新添加", (await attachmentChips()) === 4);

  // 拖放添加（在页面内构造 File 并触发 drop）
  await page.evaluate(() => {
    const file = new File(["拖放说明正文"], "拖放.txt", {
      type: "text/plain",
    });
    const dataTransfer = new DataTransfer();
    dataTransfer.items.add(file);
    const zone = document.querySelector(".composer-wrap");
    zone?.dispatchEvent(
      new DragEvent("drop", {
        bubbles: true,
        cancelable: true,
        dataTransfer,
      }),
    );
  });
  await page.waitForFunction(
    () =>
      document.querySelectorAll('[data-testid="composer-attachment"]')
        .length === 5,
    null,
    { timeout: 10000 },
  );
  await page.getByRole("button", { name: "移除附件 拖放.txt" }).click();
  await page.waitForFunction(
    () =>
      document.querySelectorAll('[data-testid="composer-attachment"]')
        .length === 4,
    null,
    { timeout: 5000 },
  );
  check("拖放文件可添加到输入区", true);

  // 发送带正文的附件消息
  await page.fill('[data-testid="composer-input"]', "请结合这些附件总结结论。");
  await page.getByTestId("send").click();
  await page.waitForFunction(
    () =>
      document.querySelectorAll('[data-testid="user-attachments"]').length ===
      1,
    null,
    { timeout: 10000 },
  );
  await waitIdle();
  const firstAttachments = page
    .locator('[data-testid="user-attachments"]')
    .first();
  check(
    "发送后用户消息显示 1 张图片与 3 个文件卡片",
    (await firstAttachments
      .locator('[data-testid="user-attachment-image"]')
      .count()) === 1 &&
      (await firstAttachments
        .locator('[data-testid="user-attachment-file"]')
        .count()) === 3 &&
      (await page.locator(".user-text").first().innerText()).includes(
        "请结合这些附件总结结论。",
      ),
  );
  await page.waitForFunction(
    () => {
      const img = document.querySelector(
        '[data-testid="user-attachment-image"] img',
      );
      return Boolean(img?.complete && img.naturalWidth > 0);
    },
    null,
    { timeout: 10000 },
  );
  check("消息内图片缩略图加载成功", true);

  // 预览：图片缩放 → 文本 → PDF → DOCX
  await page.locator('[data-testid="user-attachment-image"]').first().click();
  await page.waitForSelector('[data-testid="attachment-preview-modal"]');
  await page.waitForSelector('[data-testid="attachment-preview-image"]');
  check(
    "点击缩略图打开图片预览",
    await page.getByTestId("attachment-preview-image").isVisible(),
  );
  await page.getByTestId("attachment-preview-zoom").click();
  check(
    "图片预览可切换原始大小",
    (await page.locator(".attachment-image-stage.is-zoomed").count()) === 1,
  );
  await page.getByRole("button", { name: "下一个附件" }).click();
  await page.waitForSelector('[data-testid="attachment-preview-text"]');
  const previewText = await page
    .getByTestId("attachment-preview-text")
    .innerText();
  check(
    "文本附件预览显示正文",
    previewText.includes("对照组准确率 91.2%。"),
    previewText.slice(0, 60),
  );
  await page.getByRole("button", { name: "下一个附件" }).click();
  await page.waitForSelector('[data-testid="attachment-preview-pdf"]', {
    timeout: 15000,
  });
  const pdfRendered = await page
    .waitForFunction(
      () => {
        const canvas = document.querySelector(
          '[data-testid="attachment-preview-pdf"] canvas',
        );
        return Boolean(canvas && canvas.width > 0 && canvas.height > 0);
      },
      null,
      { timeout: 15000 },
    )
    .then(() => true)
    .catch(() => false);
  check("PDF 附件用画布渲染出页面", pdfRendered);
  await page.getByRole("button", { name: "下一个附件" }).click();
  await page.waitForFunction(
    () =>
      document
        .querySelector('[data-testid="attachment-preview-text"]')
        ?.textContent?.includes("DOCX 初稿"),
    null,
    { timeout: 15000 },
  );
  check(
    "DOCX 附件提取正文并预览",
    (await page.getByTestId("attachment-preview-text").innerText()).includes(
      "实验组召回率 88.5%。",
    ),
  );
  await page.getByTestId("attachment-preview-close").click();
  await page.waitForSelector('[data-testid="attachment-preview-modal"]', {
    state: "detached",
  });
  await page.locator('[data-testid="user-attachment-file"]').first().click();
  await page.waitForSelector('[data-testid="attachment-preview-modal"]');
  await page.keyboard.press("Escape");
  await page.waitForSelector('[data-testid="attachment-preview-modal"]', {
    state: "detached",
  });
  check("预览弹窗支持关闭按钮与 Esc 关闭", true);

  // 仅附件消息（不输入文字）
  await page
    .locator('[data-testid="attachment-input"]')
    .setInputFiles([imagePath]);
  await page.waitForFunction(
    () =>
      document.querySelectorAll('[data-testid="composer-attachment"]')
        .length === 1,
    null,
    { timeout: 10000 },
  );
  check(
    "仅有附件时发送按钮可用",
    !(await page.getByTestId("send").isDisabled()),
  );
  await page.getByTestId("send").click();
  await page.waitForFunction(
    () =>
      document.querySelectorAll('[data-testid="user-attachments"]').length ===
      2,
    null,
    { timeout: 10000 },
  );
  await waitIdle();
  check(
    "仅附件消息发送成功且输入区清空",
    (await attachmentChips()) === 0 &&
      (await page.locator('[data-testid="user-attachments"]').count()) === 2,
  );

  const attachmentRoot = path.join(folder, ".wordhub", "attachments");
  const stored = fs.existsSync(attachmentRoot)
    ? fs
        .readdirSync(attachmentRoot, { withFileTypes: true })
        .filter((entry) => entry.isDirectory())
    : [];
  check(
    "附件落盘到项目 .wordhub/attachments",
    stored.length >= 5 &&
      stored.every((entry) =>
        fs
          .readdirSync(path.join(attachmentRoot, entry.name))
          .some(
            (name) =>
              fs.statSync(path.join(attachmentRoot, entry.name, name)).size > 0,
          ),
      ),
    `${stored.length} 个附件目录`,
  );
  check("页面没有未捕获错误", pageErrors.length === 0, pageErrors.join("; "));

  // 重启应用：验证历史恢复与重新读取附件预览
  await closeApp(app);
  app = await launch();
  page = await app.firstWindow();
  const restoreErrors = [];
  page.on("pageerror", (error) => restoreErrors.push(error.message));
  await page.waitForSelector(".app");
  await page.waitForFunction(
    () =>
      document
        .querySelector('[data-testid="worker-status"]')
        ?.textContent?.includes("待命"),
    null,
    { timeout: 20000 },
  );
  await page.waitForFunction(
    () =>
      document.querySelectorAll('[data-testid="user-attachments"]').length ===
      2,
    null,
    { timeout: 20000 },
  );
  const restoredImages = page.locator('[data-testid="user-attachment-image"]');
  const restoredFiles = page.locator('[data-testid="user-attachment-file"]');
  check(
    "重启后恢复两条消息的附件卡片",
    (await restoredImages.count()) === 2 && (await restoredFiles.count()) === 3,
  );
  const restoredThumbLoaded = await page
    .waitForFunction(
      () => {
        const images = Array.from(
          document.querySelectorAll(
            '[data-testid="user-attachment-image"] img',
          ),
        );
        return (
          images.length === 2 &&
          images.every((img) => img.complete && img.naturalWidth > 0)
        );
      },
      null,
      { timeout: 15000 },
    )
    .then(() => true)
    .catch(() => false);
  check("重启后缩略图通过磁盘附件重新加载", restoredThumbLoaded);
  await restoredFiles.first().click();
  await page.waitForSelector('[data-testid="attachment-preview-text"]');
  check(
    "重启后仍可打开附件预览",
    (await page.getByTestId("attachment-preview-text").innerText()).includes(
      "对照组准确率 91.2%。",
    ),
  );
  await page.keyboard.press("Escape");
  await page.waitForSelector('[data-testid="attachment-preview-modal"]', {
    state: "detached",
  });
  check(
    "恢复后页面没有未捕获错误",
    restoreErrors.length === 0,
    restoreErrors.join("; "),
  );
  await closeApp(app);
} finally {
  if (app) await closeApp(app).catch(() => undefined);
  const failed = findings.filter((finding) => !finding.passed);
  console.log(`\n${findings.length - failed.length}/${findings.length} 通过`);
  await fsp
    .rm(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 400 })
    .catch(() => undefined);
  if (failed.length || findings.length === 0) process.exitCode = 1;
}
