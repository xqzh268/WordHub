import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { JSDOM } from "jsdom";
import JSZip from "jszip";
import { afterEach, describe, expect, it } from "vitest";
import {
  exportAcademicTemplateDocx,
  fillDocxTemplate,
  inspectDocxTemplate,
  summarizeDocxTemplate,
} from "./docx-template.js";

const W_NS = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
const roots: string[] = [];

async function tempDir(prefix: string): Promise<string> {
  const dir = await mkdtemp(path.join(os.tmpdir(), prefix));
  roots.push(dir);
  return dir;
}

afterEach(async () => {
  while (roots.length) {
    const dir = roots.pop();
    if (dir) await rm(dir, { recursive: true, force: true });
  }
});

/** 构造真实的多节带封面、页眉页脚、自定义页边距、目录域及中文标题样式的 `.docx` 模板。 */
async function createRichThesisTemplate(targetPath: string): Promise<Buffer> {
  const zip = new JSZip();

  zip.file(
    "[Content_Types].xml",
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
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
  <w:style w:type="paragraph" w:default="1" w:styleId="BodyNormalZh">
    <w:name w:val="正文"/>
    <w:rPr><w:rFonts w:eastAsia="宋体"/><w:sz w:val="24"/></w:rPr>
  </w:style>
  <w:style w:type="paragraph" w:styleId="1">
    <w:name w:val="heading 1"/>
    <w:pPr><w:outlineLvl w:val="0"/></w:pPr>
    <w:rPr><w:b/><w:rFonts w:eastAsia="黑体"/><w:sz w:val="32"/></w:rPr>
  </w:style>
  <w:style w:type="paragraph" w:styleId="2">
    <w:name w:val="heading 2"/>
    <w:pPr><w:outlineLvl w:val="1"/></w:pPr>
    <w:rPr><w:b/><w:rFonts w:eastAsia="黑体"/><w:sz w:val="28"/></w:rPr>
  </w:style>
</w:styles>`,
  );

  zip.file(
    "word/header1.xml",
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:hdr xmlns:w="${W_NS}"><w:p><w:r><w:t>某高校硕士学位论文</w:t></w:r></w:p></w:hdr>`,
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
    <w:p><w:pPr><w:jc w:val="center"/></w:pPr><w:r><w:t>XX大学研究生学位论文封面</w:t></w:r></w:p>
    <w:p><w:pPr><w:sectPr><w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="1440" w:right="1800" w:bottom="1440" w:left="1800"/></w:sectPr></w:pPr></w:p>
    <w:sdt>
      <w:sdtPr><w:docPartObj><w:docPartGallery w:val="Table of Contents"/></w:docPartObj></w:sdtPr>
      <w:sdtContent>
        <w:p><w:r><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:instrText xml:space="preserve"> TOC \\o "1-3" \\h \\z \\u </w:instrText></w:r><w:r><w:fldChar w:fldCharType="separate"/></w:r><w:r><w:t>旧目录占位</w:t></w:r><w:r><w:fldChar w:fldCharType="end"/></w:r></w:p>
      </w:sdtContent>
    </w:sdt>
    <w:p><w:pPr><w:pStyle w:val="1"/></w:pPr><w:r><w:t>摘要</w:t></w:r></w:p>
    <w:p><w:pPr><w:pStyle w:val="BodyNormalZh"/></w:pPr><w:r><w:t>此处填写中文摘要占位文本。</w:t></w:r></w:p>
    <w:p><w:pPr><w:pStyle w:val="1"/><w:jc w:val="center"/></w:pPr><w:r><w:t>第一章 绪论</w:t></w:r></w:p>
    <w:p><w:pPr><w:pStyle w:val="BodyNormalZh"/></w:pPr><w:r><w:t>这里写绪论占位内容。</w:t></w:r></w:p>
    <w:sectPr>
      <w:headerReference w:type="default" r:id="rId2"/>
      <w:footerReference w:type="default" r:id="rId3"/>
      <w:pgSz w:w="11906" w:h="16838"/>
      <w:pgMar w:top="1701" w:right="1588" w:bottom="1701" w:left="1588"/>
    </w:sectPr>
  </w:body>
</w:document>`,
  );

  const bytes = await zip.generateAsync({ type: "nodebuffer" });
  await mkdir(path.dirname(targetPath), { recursive: true });
  await writeFile(targetPath, bytes);
  return bytes;
}

describe("Word (.docx) 模板解析与保样式回填引擎", () => {
  it("准确解析样式 ID、章节骨架、页眉页脚、目录域与页边距", async () => {
    const dir = await tempDir("wordhub-docx-inspect-");
    const tplPath = path.join(dir, "thesis-template.docx");
    await createRichThesisTemplate(tplPath);

    const inspection = await inspectDocxTemplate(tplPath);
    expect(inspection.fileName).toBe("thesis-template.docx");
    expect(inspection.headingStyles).toEqual({ h1: "1", h2: "2" });
    expect(inspection.bodyStyleId).toBe("BodyNormalZh");
    expect(inspection.hasToc).toBe(true);
    expect(inspection.headerCount).toBe(1);
    expect(inspection.footerCount).toBe(1);
    expect(inspection.hasCoverOrFrontMatter).toBe(true);
    expect(inspection.sections.map((s) => s.title)).toEqual([
      "摘要",
      "第一章 绪论",
    ]);
    expect(inspection.marginsMm.top).toBeCloseTo(30, 0);
    expect(inspection.marginsMm.left).toBeCloseTo(28, 0);

    const summary = summarizeDocxTemplate(inspection);
    expect(summary).toContain("thesis-template.docx");
    expect(summary).toContain("H1=1");
    expect(summary).toContain("目录域=有");
    expect(summary).toContain("第一章 绪论");
  });

  it("保样式回填匹配章并追加新章，保留封面/页眉页脚/页边距/样式，标记 TOC 更新且绝不修改原模板", async () => {
    const dir = await tempDir("wordhub-docx-fill-");
    const tplPath = path.join(dir, "school-template.docx");
    const outPath = path.join(dir, "thesis-filled.docx");
    const originalBytes = await createRichThesisTemplate(tplPath);

    const result = await fillDocxTemplate({
      templatePath: tplPath,
      outPath,
      chapters: [
        {
          name: "第01章 绪论.md",
          markdown: [
            "# 第一章 绪论",
            "",
            "本文针对**多智能体协作**与`OOXML`样式保持开展研究。",
            "",
            "## 1.1 核心对比指标",
            "",
            "| 方法 | 准确率 | 延迟 |",
            "| --- | --- | --- |",
            "| DualChannel | 94.6% | 4.2ms |",
            "",
            "- 支持代码仓只读检索",
            "> 本句为关键结论引用。",
          ].join("\n"),
        },
        {
          name: "第02章 实验设计.md",
          markdown: [
            "# 第二章 实验设计与系统实现",
            "",
            "系统在保持原模板样式的前提下完成全自动章节填充。",
            "",
            "```python",
            "print('verified')",
            "```",
          ].join("\n"),
        },
      ],
    });

    expect(result.matchedCount).toBe(1);
    expect(result.appendedCount).toBe(1);
    expect(result.preservedHeaders).toBe(1);
    expect(result.preservedFooters).toBe(1);
    expect(result.tocMarkedDirty).toBe(true);
    expect(result.details).toEqual([
      {
        chapterTitle: "第一章 绪论",
        action: "matched",
        matchedSection: "第一章 绪论",
      },
      {
        chapterTitle: "第二章 实验设计与系统实现",
        action: "appended",
      },
    ]);

    // 原模板文件字节完全未变
    expect(await readFile(tplPath)).toEqual(originalBytes);

    // 解析输出 .docx 验证内部 XML、样式、封面、页眉页脚、表格与 TOC
    const outZip = await JSZip.loadAsync(await readFile(outPath));
    expect(await outZip.file("word/header1.xml")?.async("string")).toContain(
      "某高校硕士学位论文",
    );
    expect(await outZip.file("word/footer1.xml")?.async("string")).toContain(
      "第 1 页",
    );
    expect(await outZip.file("word/styles.xml")?.async("string")).toContain(
      'w:styleId="BodyNormalZh"',
    );
    const settingsXml = await outZip.file("word/settings.xml")?.async("string");
    expect(settingsXml).toContain("updateFields");
    expect(await outZip.file("[Content_Types].xml")?.async("string")).toContain(
      "/word/settings.xml",
    );

    const outDocXml = await outZip.file("word/document.xml")?.async("string");
    expect(outDocXml).toBeTruthy();
    const outDom = new JSDOM(outDocXml!, { contentType: "text/xml" }).window
      .document;
    expect(outDom.getElementsByTagName("parsererror")).toHaveLength(0);

    const text = outDocXml!;
    // 原封面和未覆盖的摘要仍完整保留，占位词“这里写绪论占位内容”已被替换
    expect(text).toContain("XX大学研究生学位论文封面");
    expect(text).toContain("此处填写中文摘要占位文本");
    expect(text).not.toContain("这里写绪论占位内容");
    // 回填正文、二级标题、表格与追加章节均已写入且引用原模板样式 ID
    expect(text).toContain("多智能体协作");
    expect(text).toContain("DualChannel");
    expect(text).toContain("第二章 实验设计与系统实现");
    expect(text).toContain('w:val="2"');
    expect(text).toContain('w:val="BodyNormalZh"');
    expect(outDom.getElementsByTagNameNS(W_NS, "tbl").length).toBeGreaterThan(
      0,
    );

    const dirtyBegin = Array.from(
      outDom.getElementsByTagNameNS(W_NS, "fldChar"),
    ).find((el) => el.getAttributeNS(W_NS, "fldCharType") === "begin");
    expect(dirtyBegin?.getAttributeNS(W_NS, "dirty")).toBe("true");
  });

  it("禁止导出覆盖原模板、拒绝无效压缩包，并能从受控文稿目录按模板导出", async () => {
    const dir = await tempDir("wordhub-docx-guard-");
    const tplPath = path.join(dir, "template.docx");
    const badPath = path.join(dir, "broken.docx");
    await createRichThesisTemplate(tplPath);
    await writeFile(badPath, "not a zip archive", "utf8");

    await expect(inspectDocxTemplate(badPath)).rejects.toThrow(/\.docx/u);
    await expect(
      fillDocxTemplate({
        templatePath: tplPath,
        outPath: tplPath,
        chapters: [{ name: "第一章.md", markdown: "# 第一章\n\n测试" }],
      }),
    ).rejects.toThrow(/不能与原 Word 模板相同/u);

    await mkdir(path.join(dir, "thesis", "drafts"), { recursive: true });
    await writeFile(
      path.join(dir, "thesis", "drafts", "第01章.md"),
      "# 第一章 绪论\n\n受控目录导出的正文。\n",
      "utf8",
    );
    const outPath = path.join(dir, "exported-thesis.docx");
    const res = await exportAcademicTemplateDocx({
      folder: dir,
      directory: "thesis/drafts",
      templatePath: tplPath,
      scope: "book",
      outPath,
    });
    expect(res.chapters).toBe(1);
    expect(res.matchedCount).toBe(1);
    const exportedZip = await JSZip.loadAsync(await readFile(outPath));
    expect(
      await exportedZip.file("word/document.xml")?.async("string"),
    ).toContain("受控目录导出的正文");
  });
});
