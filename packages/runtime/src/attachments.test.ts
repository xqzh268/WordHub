import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import {
  CHAT_ATTACHMENT_LIMITS,
  type ChatAttachment,
} from "@wordhub/contracts";
import { Document, Packer, Paragraph } from "docx";
import { afterEach, describe, expect, it } from "vitest";
import {
  attachmentEventPayload,
  extractAttachmentText,
  prepareUserAttachmentInjection,
  resolveRuntimeAttachment,
} from "./attachments.js";

const roots: string[] = [];
const makeProject = async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "wordhub-runtime-attach-"));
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

async function putAttachment(
  root: string,
  id: string,
  storedName: string,
  bytes: Buffer,
): Promise<ChatAttachment> {
  const directory = path.join(root, ".wordhub", "attachments", id);
  await mkdir(directory, { recursive: true });
  await writeFile(path.join(directory, storedName), bytes);
  const isImage = /\.(?:png|jpe?g|webp|gif)$/iu.test(storedName);
  return {
    id,
    kind: isImage ? "image" : "file",
    name: storedName,
    mime: isImage
      ? storedName.toLowerCase().endsWith(".png")
        ? "image/png"
        : "image/jpeg"
      : storedName.endsWith(".md")
        ? "text/markdown"
        : "text/plain",
    size: bytes.length,
    path: `.wordhub/attachments/${id}/${storedName}`,
  };
}

describe("附件事件载荷", () => {
  it("保留合法附件并过滤非法项；无合法附件时省略字段", () => {
    const valid: ChatAttachment = {
      id: "att_a_1",
      kind: "image",
      name: "图.png",
      mime: "image/png",
      size: 10,
      path: ".wordhub/attachments/att_a_1/图.png",
    };
    expect(attachmentEventPayload(undefined)).toEqual({});
    expect(
      attachmentEventPayload([
        valid,
        { ...valid, path: "../secret" },
        { ...valid, id: "att_other" },
      ]),
    ).toEqual({ attachments: [valid] });
  });
});

describe("prepareUserAttachmentInjection", () => {
  it("图片转成 ImageContent，文本展开并截断到字数上限", async () => {
    const root = await makeProject();
    const image = await putAttachment(root, "att_img_1", "tiny.png", PNG_1X1);
    const longText = "长文本内容。".repeat(3000);
    const notes = await putAttachment(
      root,
      "att_txt_1",
      "notes.md",
      Buffer.from(longText, "utf8"),
    );
    const supplement = await putAttachment(
      root,
      "att_txt_2",
      "补充.txt",
      Buffer.from("补充说明内容", "utf8"),
    );
    const injection = await prepareUserAttachmentInjection(root, [
      image,
      notes,
      supplement,
    ]);
    expect(injection.images).toHaveLength(1);
    expect(injection.images[0]).toEqual({
      type: "image",
      data: PNG_1X1.toString("base64"),
      mimeType: "image/png",
    });
    expect(injection.names).toEqual(["tiny.png", "notes.md", "补充.txt"]);
    expect(injection.block).toContain("【本条消息的用户附件】");
    expect(injection.block).toContain("不要尝试用 workspace.read");
    expect(injection.block).toContain("已作为图像输入附在本条消息中");
    expect(injection.block).toContain("notes.md 内容开始（已截断");
    expect(injection.block).toContain("补充说明内容");
    expect(injection.block.endsWith("--- 补充.txt 内容结束 ---")).toBe(true);
    const longSection = injection.block.slice(
      injection.block.indexOf("notes.md 内容开始"),
    );
    expect(longSection).toContain(
      longText.slice(0, CHAT_ATTACHMENT_LIMITS.inlineTextMaxChars),
    );
    expect(longSection).not.toContain(
      longText.slice(0, CHAT_ATTACHMENT_LIMITS.inlineTextMaxChars + 10),
    );
    expect(injection.textChars).toBe(injection.block.length);
  });

  it("多个长文件超出总字数预算时平均分配篇幅，每个都有正文", async () => {
    const root = await makeProject();
    const chunk = "甲".repeat(13_000);
    const files: ChatAttachment[] = [];
    for (let index = 0; index < 3; index += 1) {
      files.push(
        await putAttachment(
          root,
          `att_cap_${index}`,
          `part-${index}.txt`,
          Buffer.from(chunk, "utf8"),
        ),
      );
    }
    const injection = await prepareUserAttachmentInjection(root, files);
    expect(injection.block).toContain("part-0.txt 内容开始（已截断");
    expect(injection.block).toContain("part-1.txt 内容开始（已截断");
    expect(injection.block).toContain("part-2.txt 内容开始（已截断");
    expect(
      injection.block.split("（已截断，全文 13000 字，仅展示前 8000 字）"),
    ).toHaveLength(4);
    expect(injection.block.match(/甲/gu)).toHaveLength(
      CHAT_ATTACHMENT_LIMITS.inlineTextTotalMaxChars,
    );
    expect(injection.truncated).toBe(true);
    expect(injection.images).toEqual([]);
  });

  it("maxBlockTokens 约束整个文字块：短文件全留，长文件均分余量", async () => {
    const root = await makeProject();
    const files = [
      await putAttachment(
        root,
        "att_f_1",
        "a.txt",
        Buffer.from("甲".repeat(30_000)),
      ),
      await putAttachment(
        root,
        "att_f_2",
        "b.txt",
        Buffer.from("乙".repeat(500)),
      ),
      await putAttachment(
        root,
        "att_f_3",
        "c.txt",
        Buffer.from("丙".repeat(30_000)),
      ),
    ];
    const { block, truncated } = await prepareUserAttachmentInjection(
      root,
      files,
      { maxBlockTokens: 5000 },
    );
    const chars = (char: string) => block.split(char).length - 1;
    expect(block.length).toBeLessThanOrEqual(10_000);
    expect(block.length).toBeGreaterThan(9_900);
    expect(chars("乙")).toBe(500);
    expect(chars("甲")).toBeGreaterThan(4000);
    expect(Math.abs(chars("甲") - chars("丙"))).toBeLessThanOrEqual(1);
    expect(truncated).toBe(true);
  });

  it("每个附件分不到 1,000 字时不按 maxBlockTokens 缩水，交由总预算报错", async () => {
    const root = await makeProject();
    const file = await putAttachment(
      root,
      "att_small_1",
      "a.txt",
      Buffer.from("甲".repeat(5000)),
    );
    for (const maxBlockTokens of [500, -300]) {
      const injection = await prepareUserAttachmentInjection(root, [file], {
        maxBlockTokens,
      });
      expect(injection.block).toContain("甲".repeat(5000));
      expect(injection.truncated).toBeUndefined();
    }
  });

  it("超过内联上限的图片不进入 images，并保留提示；缺失文件不抛错", async () => {
    const root = await makeProject();
    const bigImageBytes = Buffer.alloc(
      CHAT_ATTACHMENT_LIMITS.inlineImageMaxBytes + 1,
    );
    PNG_1X1.copy(bigImageBytes, 0);
    const bigImage = await putAttachment(
      root,
      "att_big_1",
      "big.png",
      bigImageBytes,
    );
    const missing: ChatAttachment = {
      id: "att_miss_1",
      kind: "file",
      name: "ghost.txt",
      mime: "text/plain",
      size: 3,
      path: ".wordhub/attachments/att_miss_1/ghost.txt",
    };
    const traversal: ChatAttachment = {
      ...missing,
      name: "evil.txt",
      path: "../evil.txt",
    };
    const injection = await prepareUserAttachmentInjection(root, [
      bigImage,
      missing,
      traversal,
    ]);
    expect(injection.images).toEqual([]);
    expect(injection.block).toContain("图片无法内联");
    expect(injection.block).toContain("ghost.txt");
    expect(injection.block).toContain("附件不存在或已被移除");
    expect(injection.block).not.toContain("evil.txt");
  });

  it("模型不支持图片输入时不内联图像，并明确说明未发送", async () => {
    const root = await makeProject();
    const image = await putAttachment(root, "att_img_1", "tiny.png", PNG_1X1);
    const injection = await prepareUserAttachmentInjection(root, [image], {
      supportsImages: false,
    });
    expect(injection.images).toEqual([]);
    expect(injection.block).toContain("tiny.png");
    expect(injection.block).toContain("当前模型不支持图片输入");
    expect(injection.block).not.toContain("已作为图像输入");
  });

  it("解析出 PDF/DOCX/文本的正文；无法解析的 PDF 记录错误而不中断", async () => {
    const root = await makeProject();
    const pdf = await putAttachment(
      root,
      "att_pdf_1",
      "paper.pdf",
      Buffer.from("%PDF-1.4\nnot really parseable\n", "latin1"),
    );
    const txt = await putAttachment(
      root,
      "att_txt_9",
      "research.txt",
      Buffer.from("研究代码说明\n第二行", "utf8"),
    );
    const injection = await prepareUserAttachmentInjection(root, [pdf, txt]);
    expect(injection.block).toContain("paper.pdf");
    expect(injection.block).toContain("读取或解析失败");
    expect(injection.block).toContain("research.txt 内容开始");
    expect(injection.block).toContain("研究代码说明\n第二行");
  });

  it("DOCX 解析成功时展开正文，过长时截断并写明全文字数", async () => {
    const root = await makeProject();
    const docx = async (id: string, text: string) =>
      putAttachment(
        root,
        id,
        "draft.docx",
        await Packer.toBuffer(
          new Document({ sections: [{ children: [new Paragraph(text)] }] }),
        ),
      );
    const short = await prepareUserAttachmentInjection(root, [
      await docx("att_docx_1", "裴照推开质库后门"),
    ]);
    expect(short.block).toContain("draft.docx 正文开始 ---");
    expect(short.block).toContain("裴照推开质库后门");
    expect(short.truncated).toBeUndefined();
    const long = await prepareUserAttachmentInjection(root, [
      await docx("att_docx_2", "夜".repeat(20000)),
    ]);
    expect(long.block).toMatch(/已截断，全文 \d+ 字，仅展示前 12000 字/u);
    expect(long.truncated).toBe(true);
  });
});

describe("extractAttachmentText 与路径校验", () => {
  it("提取文本附件并标记超长截断", async () => {
    const root = await makeProject();
    const saved = await putAttachment(
      root,
      "att_ext_1",
      "long.txt",
      Buffer.from("字".repeat(CHAT_ATTACHMENT_LIMITS.previewTextChars + 5)),
    );
    const extracted = await extractAttachmentText(root, saved.path);
    expect(extracted.truncated).toBe(true);
    expect(extracted.text).toHaveLength(
      CHAT_ATTACHMENT_LIMITS.previewTextChars,
    );
  });

  it("越权路径和指向目录的路径会被拒绝", async () => {
    const root = await makeProject();
    await expect(
      resolveRuntimeAttachment(root, ".wordhub/attachments/att_a_b/../../x"),
    ).rejects.toThrow("无效的附件路径");
    await mkdir(
      path.join(root, ".wordhub", "attachments", "att_dir_1", "sub"),
      {
        recursive: true,
      },
    );
    await expect(
      extractAttachmentText(root, ".wordhub/attachments/att_dir_1/sub"),
    ).rejects.toThrow();
  });
});
