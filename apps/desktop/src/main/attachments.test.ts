import {
  lstat,
  mkdtemp,
  readFile,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import {
  CHAT_ATTACHMENT_LIMITS,
  isSafeAttachmentPath,
  type ChatAttachment,
} from "@wordhub/contracts";
import { afterEach, describe, expect, it } from "vitest";
import {
  inspectAttachmentPreview,
  normalizeRunAttachments,
  removeAttachmentFile,
  resolveAttachmentFile,
  saveAttachmentFile,
  sanitizeAttachmentStoredName,
} from "./attachments.js";

const roots: string[] = [];
const makeRoot = async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "wordhub-attachments-"));
  roots.push(root);
  return root;
};

afterEach(async () => {
  await Promise.all(
    roots.splice(0).map((root) => rm(root, { recursive: true, force: true })),
  );
});

const PNG_1X1 = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Y9ZbQAAAABJRU5ErkJggg==",
  "base64",
);
const base64 = (value: Buffer | string) =>
  Buffer.from(value).toString("base64");

describe("附件存储与校验", () => {
  it("规范化文件名，阻止路径分隔符、控制字符和 Windows 保留名", () => {
    expect(
      sanitizeAttachmentStoredName("..\\..\\秘密/报告 2026?.docx"),
    ).toEqual({
      displayName: "报告 2026?.docx",
      storedName: "报告 2026_.docx",
    });
    expect(sanitizeAttachmentStoredName("CON.txt").storedName).toBe("_CON.txt");
    expect(sanitizeAttachmentStoredName("a\u0000b\u001f.md")).toEqual({
      displayName: "ab.md",
      storedName: "ab.md",
    });
    expect(sanitizeAttachmentStoredName("   ").displayName).toBe("附件");
  });

  it("图片按文件头识别并落盘，预览返回 dataUrl，可正常移除", async () => {
    const root = await makeRoot();
    const saved = await saveAttachmentFile(root, {
      name: "../../截图.bin",
      mime: "application/octet-stream",
      dataBase64: base64(PNG_1X1),
    });
    expect(saved).toMatchObject({
      kind: "image",
      name: "截图.bin",
      mime: "image/png",
      size: PNG_1X1.length,
    });
    expect(isSafeAttachmentPath(saved.path)).toBe(true);
    expect(saved.path.startsWith(`.wordhub/attachments/${saved.id}/`)).toBe(
      true,
    );
    expect(await readFile(path.join(root, saved.path))).toEqual(PNG_1X1);

    const preview = await inspectAttachmentPreview(root, saved.path);
    expect(preview.preview).toBe("image");
    expect(preview.mime).toBe("image/png");
    expect(preview.dataUrl).toBe(`data:image/png;base64,${base64(PNG_1X1)}`);

    expect(await removeAttachmentFile(root, saved.path)).toBe(true);
    expect(await removeAttachmentFile(root, saved.path)).toBe(false);
    await expect(resolveAttachmentFile(root, saved.path)).rejects.toThrow(
      "附件不存在",
    );
  });

  it("文本文件保存为普通附件并返回正文预览", async () => {
    const root = await makeRoot();
    const saved = await saveAttachmentFile(root, {
      name: "笔记.md",
      mime: "text/markdown; charset=utf-8",
      dataBase64: base64("# 标题\n\n正文内容"),
    });
    expect(saved).toMatchObject({
      kind: "file",
      name: "笔记.md",
      mime: "text/markdown",
    });
    const preview = await inspectAttachmentPreview(root, saved.path);
    expect(preview).toMatchObject({
      preview: "text",
      text: "# 标题\n\n正文内容",
      truncated: false,
    });
  });

  it("拒绝伪造或暂不支持的图片格式", async () => {
    const root = await makeRoot();
    await expect(
      saveAttachmentFile(root, {
        name: "broken.png",
        mime: "image/png",
        dataBase64: base64("not an image"),
      }),
    ).rejects.toThrow("无法识别的图片文件");
    await expect(
      saveAttachmentFile(root, {
        name: "empty.png",
        mime: "image/png",
        dataBase64: "",
      }),
    ).rejects.toThrow("无法识别的图片文件");
    await expect(
      saveAttachmentFile(root, {
        name: "scan.bmp",
        mime: "image/bmp",
        dataBase64: base64("BM fake bitmap"),
      }),
    ).rejects.toThrow("暂不支持该图片格式");
    await expect(
      saveAttachmentFile(root, {
        name: "bad.txt",
        mime: "text/plain",
        dataBase64: "!!!not-base64!!!",
      }),
    ).rejects.toThrow("Base64");
  });

  it("大小上限在保存前拦截", async () => {
    const root = await makeRoot();
    const bigImage = Buffer.alloc(CHAT_ATTACHMENT_LIMITS.maxImageBytes + 1);
    PNG_1X1.copy(bigImage, 0);
    await expect(
      saveAttachmentFile(root, {
        name: "big.png",
        mime: "image/png",
        dataBase64: bigImage.toString("base64"),
      }),
    ).rejects.toThrow("上限");
    const bigFile = Buffer.alloc(CHAT_ATTACHMENT_LIMITS.maxFileBytes + 1, 0x61);
    await expect(
      saveAttachmentFile(root, {
        name: "big.txt",
        mime: "text/plain",
        dataBase64: bigFile.toString("base64"),
      }),
    ).rejects.toThrow("上限");
  });

  it("拒绝目录穿越、非法路径与符号链接", async () => {
    const root = await makeRoot();
    expect(
      isSafeAttachmentPath(".wordhub/attachments/att_a_b/../../secret"),
    ).toBe(false);
    expect(isSafeAttachmentPath("../.wordhub/attachments/att_a_b/a.txt")).toBe(
      false,
    );
    await expect(resolveAttachmentFile(root, "../outside.txt")).rejects.toThrow(
      "无效的附件路径",
    );
    await expect(
      inspectAttachmentPreview(
        root,
        ".wordhub/attachments/att_a_b/../../outside.txt",
      ),
    ).rejects.toThrow("无效的附件路径");

    const saved = await saveAttachmentFile(root, {
      name: "note.txt",
      mime: "text/plain",
      dataBase64: base64("original"),
    });
    const linkPath = path.join(
      root,
      ".wordhub",
      "attachments",
      saved.id,
      "alias.txt",
    );
    try {
      await symlink(path.join(root, saved.path), linkPath);
    } catch (error) {
      // Windows 未开启开发者模式时可能没有创建符号链接的权限。
      if ((error as NodeJS.ErrnoException).code === "EPERM") return;
      throw error;
    }
    const aliasPath = `.wordhub/attachments/${saved.id}/alias.txt`;
    await expect(resolveAttachmentFile(root, aliasPath)).rejects.toThrow(
      "符号链接",
    );
  });

  it("PDF、DOCX 与其他格式返回对应的预览类型或说明", async () => {
    const root = await makeRoot();
    const pdf = await saveAttachmentFile(root, {
      name: "paper.pdf",
      mime: "application/pdf",
      dataBase64: base64(
        "%PDF-1.4\n1 0 obj\n<<>>\nendobj\ntrailer\n<<>>\n%%EOF\n",
      ),
    });
    const pdfPreview = await inspectAttachmentPreview(root, pdf.path);
    expect(pdfPreview.preview).toBe("pdf");
    expect(pdfPreview.dataUrl?.startsWith("data:application/pdf;base64,")).toBe(
      true,
    );

    const brokenPdf = await saveAttachmentFile(root, {
      name: "broken.pdf",
      mime: "application/pdf",
      dataBase64: base64("not a pdf"),
    });
    expect(await inspectAttachmentPreview(root, brokenPdf.path)).toMatchObject({
      preview: "unsupported",
    });
    expect(
      (await inspectAttachmentPreview(root, brokenPdf.path)).note,
    ).toContain("PDF");

    const docx = await saveAttachmentFile(root, {
      name: "thesis.docx",
      mime: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
      dataBase64: base64("PK fake docx bytes"),
    });
    expect((await inspectAttachmentPreview(root, docx.path)).note).toBe(
      "正在读取 DOCX 正文…",
    );

    const binary = await saveAttachmentFile(root, {
      name: "archive.zip",
      mime: "application/zip",
      dataBase64: base64("PK\u0003\u0004 fake"),
    });
    const binaryPreview = await inspectAttachmentPreview(root, binary.path);
    expect(binaryPreview.preview).toBe("unsupported");
    expect(binaryPreview.note).toContain("暂不支持内嵌预览");
  });
});

describe("normalizeRunAttachments", () => {
  const savedFixture = async (root: string) => {
    const image = await saveAttachmentFile(root, {
      name: "图.png",
      mime: "image/png",
      dataBase64: base64(PNG_1X1),
    });
    const file = await saveAttachmentFile(root, {
      name: "资料.txt",
      mime: "text/plain",
      dataBase64: base64("附件正文"),
    });
    return { image, file };
  };

  it("只接受项目附件目录中真实存在的文件，并按实际内容纠正元数据", async () => {
    const root = await makeRoot();
    const { image, file } = await savedFixture(root);
    const normalized = await normalizeRunAttachments(root, [
      {
        ...image,
        name: "../../伪装/图.png",
        mime: "application/octet-stream",
        size: 999,
      },
      file,
      file,
    ]);
    expect(normalized).toHaveLength(2);
    expect(normalized[0]).toMatchObject({
      id: image.id,
      kind: "image",
      name: "图.png",
      mime: "image/png",
      size: PNG_1X1.length,
      path: image.path,
    });
    expect(normalized[1]).toMatchObject({
      id: file.id,
      kind: "file",
      mime: "text/plain",
      path: file.path,
    });
  });

  it("拒绝越权路径、伪造 ID、错误类型与缺失文件", async () => {
    const root = await makeRoot();
    const { image, file } = await savedFixture(root);
    expect(await normalizeRunAttachments(root, undefined)).toEqual([]);
    expect(await normalizeRunAttachments(root, [])).toEqual([]);
    await expect(normalizeRunAttachments(root, "x")).rejects.toThrow(
      "附件信息格式无效",
    );
    await expect(normalizeRunAttachments(undefined, [image])).rejects.toThrow(
      "请先链接项目文件夹",
    );
    await expect(
      normalizeRunAttachments(root, [{ ...image, path: "../outside.png" }]),
    ).rejects.toThrow("附件路径无效");
    await expect(
      normalizeRunAttachments(root, [{ ...image, id: file.id }]),
    ).rejects.toThrow("附件信息无效");
    await expect(
      normalizeRunAttachments(root, [{ ...file, kind: "image" as const }]),
    ).rejects.toThrow("图片内容无法识别");
    await expect(
      normalizeRunAttachments(root, [
        {
          ...image,
          path: `.wordhub/attachments/${image.id}/missing.png`,
        },
      ]),
    ).rejects.toThrow("附件不存在或已被移除");
    await expect(
      normalizeRunAttachments(
        root,
        Array.from(
          { length: CHAT_ATTACHMENT_LIMITS.maxCount + 1 },
          () => image,
        ),
      ),
    ).rejects.toThrow(`最多添加 ${CHAT_ATTACHMENT_LIMITS.maxCount} 个附件`);
    expect((await lstat(path.join(root, image.path))).isFile()).toBe(true);
  });

  it("多个附件总大小超过上限时拒绝", async () => {
    const root = await makeRoot();
    const attachments: ChatAttachment[] = [];
    for (let index = 0; index < 3; index += 1) {
      const saved = await saveAttachmentFile(root, {
        name: `blob-${index}.bin`,
        mime: "application/octet-stream",
        dataBase64: base64(Buffer.alloc(1024, index)),
      });
      const target = path.join(root, saved.path);
      await writeFile(target, "");
      const { truncate } = await import("node:fs/promises");
      await truncate(target, 15 * 1024 * 1024);
      attachments.push({ ...saved, size: 15 * 1024 * 1024 });
    }
    await expect(normalizeRunAttachments(root, attachments)).rejects.toThrow(
      "附件总大小",
    );
  });
});
