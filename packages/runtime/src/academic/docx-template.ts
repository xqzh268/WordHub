import { replaceFile } from "@wordhub/store";
import { randomUUID } from "node:crypto";
import {
  mkdir,
  readFile,
  realpath,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import path from "node:path";
import { DEFAULT_MANUSCRIPT_DIR } from "@wordhub/academic";
import { chapterNumberTokenInText, parseChapterNumber } from "@wordhub/novel";
import { JSDOM } from "jsdom";
import JSZip from "jszip";
import { listChapters, readChapter } from "../chapters/service.js";
import type { ExportChapter } from "../export/txt.js";
import { chapterTitle } from "../export/txt.js";
import { LIMITS } from "../references/types.js";

const W_NS = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
const XML_NS = "http://www.w3.org/XML/1998/namespace";
const REL_NS = "http://schemas.openxmlformats.org/package/2006/relationships";
const CT_NS = "http://schemas.openxmlformats.org/package/2006/content-types";
const SETTINGS_REL_TYPE =
  "http://schemas.openxmlformats.org/officeDocument/2006/relationships/settings";
const SETTINGS_CONTENT_TYPE =
  "application/vnd.openxmlformats-officedocument.wordprocessingml.settings+xml";

const MAX_TEMPLATE_FILE_BYTES = 50 * 1024 * 1024;
const TWIPS_PER_INCH = 1440;
const MM_PER_INCH = 25.4;

export interface DocxTemplateSection {
  index: number;
  bodyIndex: number;
  level: 1 | 2 | 3 | 4;
  title: string;
  styleId?: string;
}

export interface DocxTemplateMarginsMm {
  top?: number;
  bottom?: number;
  left?: number;
  right?: number;
}

export interface DocxTemplateInspection {
  templatePath: string;
  fileName: string;
  headingStyles: {
    h1?: string;
    h2?: string;
    h3?: string;
    h4?: string;
  };
  bodyStyleId: string;
  sections: DocxTemplateSection[];
  hasToc: boolean;
  headerCount: number;
  footerCount: number;
  hasNumbering: boolean;
  hasCoverOrFrontMatter: boolean;
  marginsMm: DocxTemplateMarginsMm;
}

export interface FillDocxTemplateInput {
  templatePath: string;
  chapters: readonly ExportChapter[];
  outPath: string;
}

export interface FillDocxTemplateResult {
  outPath: string;
  templatePath: string;
  bytes: number;
  chapters: number;
  matchedCount: number;
  appendedCount: number;
  preservedHeaders: number;
  preservedFooters: number;
  tocMarkedDirty: boolean;
  details: Array<{
    chapterTitle: string;
    action: "matched" | "appended";
    matchedSection?: string;
  }>;
}

type InlineRun = {
  text: string;
  bold?: boolean;
  italic?: boolean;
  code?: boolean;
};

type AcademicBlock =
  | { kind: "heading"; level: 1 | 2 | 3 | 4; runs: InlineRun[] }
  | { kind: "paragraph"; runs: InlineRun[] }
  | { kind: "quote"; runs: InlineRun[] }
  | { kind: "list-item"; ordered: boolean; marker: string; runs: InlineRun[] }
  | { kind: "code"; lines: string[] }
  | { kind: "table"; headers: InlineRun[][]; rows: InlineRun[][][] }
  | { kind: "rule" };

type StyleDetection = {
  headingStyles: DocxTemplateInspection["headingStyles"];
  headingLevelById: Map<string, 1 | 2 | 3 | 4>;
  bodyStyleId: string;
};

function parseXml(text: string, label: string): Document {
  try {
    const dom = new JSDOM(text, { contentType: "text/xml" });
    const doc = dom.window.document;
    if (!doc.documentElement) {
      throw new Error("空 XML 文档");
    }
    if (
      doc.documentElement.localName === "parsererror" ||
      doc.getElementsByTagName("parsererror").length > 0
    ) {
      throw new Error("XML 解析失败");
    }
    return doc;
  } catch (error) {
    throw new Error(
      `${label} XML 无效：${error instanceof Error ? error.message : String(error)}`,
    );
  }
}

function serializeXml(doc: Document, originalXml?: string): string {
  const DomWindow = doc.defaultView;
  const serialized = DomWindow
    ? new DomWindow.XMLSerializer().serializeToString(doc)
    : doc.documentElement.outerHTML;
  const trimmed = serialized.trimStart();
  if (trimmed.startsWith("<?xml")) return serialized;
  const decl =
    originalXml?.match(/^\s*<\?xml[^?]*\?>/u)?.[0]?.trim() ??
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>';
  return `${decl}\n${serialized}`;
}

async function openDocxZip(
  filePath: string,
): Promise<{ zip: JSZip; resolvedPath: string }> {
  const resolvedPath = path.resolve(filePath);
  const info = await stat(resolvedPath).catch(() => undefined);
  if (!info?.isFile()) {
    throw new Error(`Word 模板不存在或不是普通文件：${filePath}`);
  }
  if (info.size > MAX_TEMPLATE_FILE_BYTES) {
    throw new Error("Word 模板体积超过 50 MB 上限");
  }
  const buffer = await readFile(resolvedPath);
  let zip: JSZip;
  try {
    zip = await JSZip.loadAsync(buffer);
  } catch {
    throw new Error("所选文件不是有效的 .docx 压缩包，无法解析");
  }
  const names = Object.keys(zip.files);
  if (names.length > LIMITS.zipEntries) {
    throw new Error(`DOCX 条目过多（${names.length}），已拒绝`);
  }
  let uncompressedTotal = 0;
  for (const name of names) {
    const meta = (
      zip.files[name] as unknown as {
        _data?: { uncompressedSize?: number };
      }
    )._data;
    uncompressedTotal += meta?.uncompressedSize ?? 0;
  }
  if (uncompressedTotal > LIMITS.zipUncompressedBytes) {
    throw new Error("DOCX 解压后体积过大，已拒绝");
  }
  if (!zip.file("word/document.xml")) {
    throw new Error("这不是有效的 .docx 模板（缺少 word/document.xml）");
  }
  return { zip, resolvedPath };
}

function paragraphText(paragraph: Element): string {
  let out = "";
  for (const node of Array.from(paragraph.getElementsByTagNameNS(W_NS, "*"))) {
    if (node.localName === "t" || node.localName === "delText") {
      out += node.textContent ?? "";
    } else if (node.localName === "tab") {
      out += "\t";
    } else if (node.localName === "br") {
      out += "\n";
    }
  }
  return out;
}

function directBodyChildren(body: Element): Element[] {
  return Array.from(body.childNodes).filter(
    (node): node is Element => node.nodeType === 1,
  );
}

function headingLevelKey(level: 1 | 2 | 3 | 4): "h1" | "h2" | "h3" | "h4" {
  return level === 1 ? "h1" : level === 2 ? "h2" : level === 3 ? "h3" : "h4";
}

function matchHeadingLevelFromStyle(
  styleId: string,
  name: string,
  outlineVal: string | null,
): 1 | 2 | 3 | 4 | undefined {
  const fromName = /^(?:heading|标题)\s*([1-4])$/iu.exec(name.trim());
  if (fromName?.[1]) return Number(fromName[1]) as 1 | 2 | 3 | 4;
  if (/^章标题$/u.test(name.trim())) return 1;
  const fromId = /^(?:Heading|heading|标题)?([1-4])$/u.exec(styleId.trim());
  if (fromId?.[1]) return Number(fromId[1]) as 1 | 2 | 3 | 4;
  if (outlineVal !== null && /^[0-3]$/u.test(outlineVal.trim())) {
    return (Number(outlineVal.trim()) + 1) as 1 | 2 | 3 | 4;
  }
  return undefined;
}

function detectStyles(stylesXml: string | undefined): StyleDetection {
  const headingStyles: DocxTemplateInspection["headingStyles"] = {};
  const headingLevelById = new Map<string, 1 | 2 | 3 | 4>();
  let bodyStyleId = "Normal";
  let foundExplicitBody = false;

  if (!stylesXml) {
    return { headingStyles, headingLevelById, bodyStyleId };
  }

  const doc = parseXml(stylesXml, "word/styles.xml");
  for (const style of Array.from(doc.getElementsByTagNameNS(W_NS, "style"))) {
    const type = style.getAttributeNS(W_NS, "type") ?? "";
    if (type !== "paragraph") continue;
    const styleId = style.getAttributeNS(W_NS, "styleId")?.trim() ?? "";
    if (!styleId) continue;

    const name =
      style
        .getElementsByTagNameNS(W_NS, "name")[0]
        ?.getAttributeNS(W_NS, "val")
        ?.trim() ?? "";
    const outlineVal =
      style
        .getElementsByTagNameNS(W_NS, "outlineLvl")[0]
        ?.getAttributeNS(W_NS, "val") ?? null;
    const isDefault = style.getAttributeNS(W_NS, "default") === "1";

    const level = matchHeadingLevelFromStyle(styleId, name, outlineVal);
    if (level) {
      headingLevelById.set(styleId, level);
      const key = headingLevelKey(level);
      if (!headingStyles[key]) headingStyles[key] = styleId;
    }

    if (
      /^(?:normal|正文|body\s*text)$/iu.test(name) ||
      /^(?:Normal|BodyText)$/iu.test(styleId)
    ) {
      bodyStyleId = styleId;
      foundExplicitBody = true;
    } else if (!foundExplicitBody && isDefault) {
      bodyStyleId = styleId;
    }
  }

  return { headingStyles, headingLevelById, bodyStyleId };
}

function paragraphHeadingLevel(
  paragraph: Element,
  styles: StyleDetection,
): { level?: 1 | 2 | 3 | 4; styleId?: string } {
  const pPr = directChild(paragraph, "pPr");
  const styleId =
    pPr
      ?.getElementsByTagNameNS(W_NS, "pStyle")[0]
      ?.getAttributeNS(W_NS, "val") ?? undefined;
  if (styleId) {
    const mapped = styles.headingLevelById.get(styleId);
    if (mapped) return { level: mapped, styleId };
    const heuristic = matchHeadingLevelFromStyle(styleId, "", null);
    if (heuristic) return { level: heuristic, styleId };
  }
  const directOutline =
    pPr
      ?.getElementsByTagNameNS(W_NS, "outlineLvl")[0]
      ?.getAttributeNS(W_NS, "val") ?? null;
  if (directOutline !== null && /^[0-3]$/u.test(directOutline.trim())) {
    return {
      level: (Number(directOutline.trim()) + 1) as 1 | 2 | 3 | 4,
      styleId,
    };
  }
  return { styleId };
}

function isWElement(node: ChildNode, localName: string): node is Element {
  return (
    node.nodeType === 1 &&
    (node as Element).namespaceURI === W_NS &&
    (node as Element).localName === localName
  );
}

function directChild(parent: Element, localName: string): Element | undefined {
  return Array.from(parent.childNodes).find((node): node is Element =>
    isWElement(node, localName),
  );
}

function isTocElement(element: Element): boolean {
  for (const part of Array.from(
    element.getElementsByTagNameNS(W_NS, "docPartGallery"),
  )) {
    const val = part.getAttributeNS(W_NS, "val") ?? "";
    if (/table of contents/iu.test(val)) return true;
  }
  for (const instr of Array.from(
    element.getElementsByTagNameNS(W_NS, "instrText"),
  )) {
    if (/\bTOC\b/iu.test(instr.textContent ?? "")) return true;
  }
  for (const fld of Array.from(
    element.getElementsByTagNameNS(W_NS, "fldSimple"),
  )) {
    const instr = fld.getAttributeNS(W_NS, "instr") ?? "";
    if (/\bTOC\b/iu.test(instr)) return true;
  }
  return false;
}

function extractMarginsMm(body: Element): DocxTemplateMarginsMm {
  const sectPrList = Array.from(body.getElementsByTagNameNS(W_NS, "sectPr"));
  const sectPr = sectPrList.at(-1);
  const pgMar = sectPr
    ? Array.from(sectPr.getElementsByTagNameNS(W_NS, "pgMar"))[0]
    : undefined;
  if (!pgMar) return {};

  const toMm = (attr: string): number | undefined => {
    const raw = pgMar.getAttributeNS(W_NS, attr);
    if (!raw) return undefined;
    const twips = Number(raw);
    if (!Number.isFinite(twips)) return undefined;
    return Math.round(((twips * MM_PER_INCH) / TWIPS_PER_INCH) * 10) / 10;
  };

  const top = toMm("top");
  const bottom = toMm("bottom");
  const left = toMm("left");
  const right = toMm("right");
  return {
    ...(top !== undefined ? { top } : {}),
    ...(bottom !== undefined ? { bottom } : {}),
    ...(left !== undefined ? { left } : {}),
    ...(right !== undefined ? { right } : {}),
  };
}

/** 解析现有 Word `.docx` 模板的样式表、页眉页脚、页边距、目录域及章节骨架。 */
export async function inspectDocxTemplate(
  templatePath: string,
): Promise<DocxTemplateInspection> {
  const { zip, resolvedPath } = await openDocxZip(templatePath);
  const documentXml = await zip.file("word/document.xml")?.async("string");
  if (!documentXml) {
    throw new Error("Word 模板缺少 word/document.xml");
  }
  const stylesXml = await zip.file("word/styles.xml")?.async("string");
  const styles = detectStyles(stylesXml);
  const doc = parseXml(documentXml, "word/document.xml");
  const body = doc.getElementsByTagNameNS(W_NS, "body")[0];
  if (!body) throw new Error("Word 模板缺少 <w:body> 节点");

  const children = directBodyChildren(body);
  const sections: DocxTemplateSection[] = [];
  let hasToc = false;

  children.forEach((child, bodyIndex) => {
    if (isTocElement(child)) hasToc = true;
    if (child.namespaceURI !== W_NS || child.localName !== "p") return;
    const { level, styleId } = paragraphHeadingLevel(child, styles);
    if (!level) return;
    const title = paragraphText(child).replace(/\s+/gu, " ").trim();
    if (!title) return;
    sections.push({
      index: sections.length,
      bodyIndex,
      level,
      title,
      ...(styleId ? { styleId } : {}),
    });
  });

  const firstContentBodyIndex = sections[0]?.bodyIndex ?? children.length;
  const hasCoverOrFrontMatter = children
    .slice(0, firstContentBodyIndex)
    .some((node) => {
      if (node.namespaceURI !== W_NS) return false;
      if (node.localName === "tbl") return true;
      if (node.localName !== "p") return false;
      const pPr = directChild(node, "pPr");
      const hasSect =
        Boolean(pPr?.getElementsByTagNameNS(W_NS, "sectPr").length) ||
        Boolean(
          node.getElementsByTagNameNS(W_NS, "br").length &&
            Array.from(node.getElementsByTagNameNS(W_NS, "br")).some(
              (br) => br.getAttributeNS(W_NS, "type") === "page",
            ),
        );
      return hasSect || paragraphText(node).trim().length > 0;
    });

  const zipNames = Object.keys(zip.files);
  const headerCount = zipNames.filter((name) =>
    /^word\/header\d*\.xml$/iu.test(name),
  ).length;
  const footerCount = zipNames.filter((name) =>
    /^word\/footer\d*\.xml$/iu.test(name),
  ).length;
  const hasNumbering = Boolean(zip.file("word/numbering.xml"));

  return {
    templatePath: resolvedPath,
    fileName: path.basename(resolvedPath),
    headingStyles: styles.headingStyles,
    bodyStyleId: styles.bodyStyleId,
    sections,
    hasToc,
    headerCount,
    footerCount,
    hasNumbering,
    hasCoverOrFrontMatter,
    marginsMm: extractMarginsMm(body),
  };
}

/** 将模板分析结果格式化为注入上下文与纲领问答的简明摘要（<= 500 字）。 */
export function summarizeDocxTemplate(
  inspection: DocxTemplateInspection,
): string {
  const MAX_LEN = 500;
  const styleDesc = [
    inspection.headingStyles.h1 ? `H1=${inspection.headingStyles.h1}` : null,
    inspection.headingStyles.h2 ? `H2=${inspection.headingStyles.h2}` : null,
    inspection.headingStyles.h3 ? `H3=${inspection.headingStyles.h3}` : null,
    `正文=${inspection.bodyStyleId}`,
  ]
    .filter(Boolean)
    .join("，");
  const topSections = inspection.sections
    .filter((sec) => sec.level <= 2)
    .slice(0, 12)
    .map((sec) => (sec.level === 1 ? sec.title : `  ${sec.title}`));
  const lines = [
    `已绑定 Word 模板：${inspection.fileName}`,
    `模板样式与版式：${styleDesc}；页眉 ${inspection.headerCount} / 页脚 ${inspection.footerCount}；目录域=${inspection.hasToc ? "有" : "无"}；封面前置=${inspection.hasCoverOrFrontMatter ? "有" : "无"}`,
    topSections.length
      ? `模板检测章节骨架：${topSections.join("；")}`
      : "模板检测章节骨架：未检出预设标题节，导出时将在正文区依次追加章节",
  ];
  const text = lines.join("\n");
  return text.length <= MAX_LEN ? text : `${text.slice(0, MAX_LEN - 1)}…`;
}

function parseAcademicInline(text: string): InlineRun[] {
  const runs: InlineRun[] = [];
  let bold = false;
  let italic = false;
  let code = false;
  let buffer = "";

  const flush = () => {
    if (buffer) {
      runs.push({
        text: buffer,
        ...(bold ? { bold: true } : {}),
        ...(italic ? { italic: true } : {}),
        ...(code ? { code: true } : {}),
      });
    }
    buffer = "";
  };

  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i] ?? "";
    const next = text[i + 1];
    if (ch === "\\" && next !== undefined && "\\*_`".includes(next)) {
      buffer += next;
      i += 1;
    } else if (ch === "`") {
      flush();
      code = !code;
    } else if (!code && (ch === "*" || ch === "_") && next === ch) {
      flush();
      bold = !bold;
      i += 1;
    } else if (!code && (ch === "*" || ch === "_")) {
      flush();
      italic = !italic;
    } else {
      buffer += ch;
    }
  }
  flush();
  return runs;
}

const isTableRow = (line: string): boolean =>
  line.includes("|") && line.trim().length > 1;

const splitTableCells = (line: string): string[] => {
  const trimmed = line.trim().replace(/^\|/u, "").replace(/\|$/u, "");
  return trimmed.split("|").map((cell) => cell.trim());
};

const isTableSeparator = (line: string): boolean => {
  const trimmed = line.trim();
  if (!trimmed.includes("-") || !trimmed.includes("|")) return false;
  const cells = splitTableCells(trimmed);
  return cells.length > 0 && cells.every((cell) => /^:?-{2,}:?$/u.test(cell));
};

function parseAcademicMarkdown(markdown: string): {
  title?: string;
  blocks: AcademicBlock[];
} {
  const lines = markdown.replaceAll("\r\n", "\n").split("\n");
  const blocks: AcademicBlock[] = [];
  let paragraph: string[] = [];

  const flushParagraph = () => {
    if (!paragraph.length) return;
    blocks.push({
      kind: "paragraph",
      runs: parseAcademicInline(paragraph.join(" ").trim()),
    });
    paragraph = [];
  };

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i] ?? "";
    const trimmed = line.trim();

    if (!trimmed) {
      flushParagraph();
      continue;
    }

    if (/^```/u.test(trimmed)) {
      flushParagraph();
      const codeLines: string[] = [];
      for (i += 1; i < lines.length; i += 1) {
        const inner = lines[i] ?? "";
        if (/^```/u.test(inner.trim())) break;
        codeLines.push(inner);
      }
      blocks.push({ kind: "code", lines: codeLines });
      continue;
    }

    const heading = /^(#{1,4})[ \t]+(.+)$/u.exec(trimmed);
    if (heading?.[1] && heading[2]) {
      flushParagraph();
      blocks.push({
        kind: "heading",
        level: heading[1].length as 1 | 2 | 3 | 4,
        runs: parseAcademicInline(heading[2].trim()),
      });
      continue;
    }

    if (/^(?:\*{3,}|-{3,}|_{3,})$/u.test(trimmed)) {
      flushParagraph();
      blocks.push({ kind: "rule" });
      continue;
    }

    // Markdown pipe table
    const nextLine = lines[i + 1] ?? "";
    if (isTableRow(trimmed) && isTableSeparator(nextLine)) {
      flushParagraph();
      const headers = splitTableCells(trimmed).map((cell) =>
        parseAcademicInline(cell),
      );
      const rows: InlineRun[][][] = [];
      for (i += 2; i < lines.length; i += 1) {
        const rowLine = lines[i] ?? "";
        if (!rowLine.trim() || !isTableRow(rowLine)) {
          i -= 1;
          break;
        }
        const cells = splitTableCells(rowLine);
        while (cells.length < headers.length) cells.push("");
        rows.push(
          cells
            .slice(0, headers.length)
            .map((cell) => parseAcademicInline(cell)),
        );
      }
      blocks.push({ kind: "table", headers, rows });
      continue;
    }

    const quote = /^>[ \t]?(.*)$/u.exec(trimmed);
    if (quote) {
      flushParagraph();
      blocks.push({
        kind: "quote",
        runs: parseAcademicInline(quote[1] ?? ""),
      });
      continue;
    }

    const ul = /^[-*+][ \t]+(.+)$/u.exec(trimmed);
    if (ul?.[1]) {
      flushParagraph();
      blocks.push({
        kind: "list-item",
        ordered: false,
        marker: "•",
        runs: parseAcademicInline(ul[1].trim()),
      });
      continue;
    }

    const ol = /^(\d+[.)])[ \t]+(.+)$/u.exec(trimmed);
    if (ol?.[1] && ol[2]) {
      flushParagraph();
      blocks.push({
        kind: "list-item",
        ordered: true,
        marker: ol[1],
        runs: parseAcademicInline(ol[2].trim()),
      });
      continue;
    }

    paragraph.push(trimmed);
  }
  flushParagraph();

  const firstH1 = blocks.find(
    (block): block is Extract<AcademicBlock, { kind: "heading" }> =>
      block.kind === "heading" && block.level === 1,
  );
  if (!firstH1) return { blocks };
  return {
    title: firstH1.runs
      .map((run) => run.text)
      .join("")
      .trim(),
    blocks: blocks.filter((block) => block !== firstH1),
  };
}

function wEl(doc: Document, localName: string): Element {
  return doc.createElementNS(W_NS, `w:${localName}`);
}

function setWAttr(el: Element, attr: string, value: string): void {
  el.setAttributeNS(W_NS, `w:${attr}`, value);
}

function appendRun(
  doc: Document,
  paragraph: Element,
  run: InlineRun,
  baseRPr?: Element,
): void {
  const parts = run.text.split("\n");
  parts.forEach((part, index) => {
    const r = wEl(doc, "r");
    let rPr = baseRPr ? (baseRPr.cloneNode(true) as Element) : undefined;
    if (run.bold || run.italic || run.code) {
      rPr ??= wEl(doc, "rPr");
      if (run.bold && !rPr.getElementsByTagNameNS(W_NS, "b").length) {
        rPr.appendChild(wEl(doc, "b"));
      }
      if (run.italic && !rPr.getElementsByTagNameNS(W_NS, "i").length) {
        rPr.appendChild(wEl(doc, "i"));
      }
      if (run.code) {
        const fonts =
          rPr.getElementsByTagNameNS(W_NS, "rFonts")[0] ?? wEl(doc, "rFonts");
        setWAttr(fonts, "ascii", "Consolas");
        setWAttr(fonts, "hAnsi", "Consolas");
        setWAttr(fonts, "cs", "Consolas");
        if (!fonts.parentNode) rPr.appendChild(fonts);
      }
    }
    if (rPr && rPr.childNodes.length > 0) {
      r.appendChild(rPr);
    }
    if (index > 0) {
      r.appendChild(wEl(doc, "br"));
    }
    const t = wEl(doc, "t");
    t.setAttributeNS(XML_NS, "xml:space", "preserve");
    t.textContent = part;
    r.appendChild(t);
    paragraph.appendChild(r);
  });
}

function buildStyledParagraph(
  doc: Document,
  runs: readonly InlineRun[],
  styleId?: string,
  options?: { indentLeftTwips?: number; quoteBorder?: boolean },
): Element {
  const p = wEl(doc, "p");
  if (styleId || options?.indentLeftTwips || options?.quoteBorder) {
    const pPr = wEl(doc, "pPr");
    if (styleId) {
      const pStyle = wEl(doc, "pStyle");
      setWAttr(pStyle, "val", styleId);
      pPr.appendChild(pStyle);
    }
    if (options?.quoteBorder) {
      const pBdr = wEl(doc, "pBdr");
      const left = wEl(doc, "left");
      setWAttr(left, "val", "single");
      setWAttr(left, "sz", "12");
      setWAttr(left, "space", "8");
      setWAttr(left, "color", "888888");
      pBdr.appendChild(left);
      pPr.appendChild(pBdr);
    }
    if (options?.indentLeftTwips) {
      const ind = wEl(doc, "ind");
      setWAttr(ind, "left", String(options.indentLeftTwips));
      pPr.appendChild(ind);
    }
    p.appendChild(pPr);
  }
  for (const run of runs) appendRun(doc, p, run);
  return p;
}

function buildTableElement(
  doc: Document,
  block: Extract<AcademicBlock, { kind: "table" }>,
  bodyStyleId: string,
): Element {
  const tbl = wEl(doc, "tbl");
  const tblPr = wEl(doc, "tblPr");
  const tblW = wEl(doc, "tblW");
  setWAttr(tblW, "w", "5000");
  setWAttr(tblW, "type", "pct");
  tblPr.appendChild(tblW);

  const tblBorders = wEl(doc, "tblBorders");
  for (const edge of [
    "top",
    "left",
    "bottom",
    "right",
    "insideH",
    "insideV",
  ] as const) {
    const border = wEl(doc, edge);
    setWAttr(border, "val", "single");
    setWAttr(border, "sz", "4");
    setWAttr(border, "space", "0");
    setWAttr(border, "color", "666666");
    tblBorders.appendChild(border);
  }
  tblPr.appendChild(tblBorders);
  tbl.appendChild(tblPr);

  const colCount = Math.max(1, block.headers.length);
  const colWidth = Math.floor(9000 / colCount);
  const tblGrid = wEl(doc, "tblGrid");
  for (let i = 0; i < colCount; i += 1) {
    const col = wEl(doc, "gridCol");
    setWAttr(col, "w", String(colWidth));
    tblGrid.appendChild(col);
  }
  tbl.appendChild(tblGrid);

  const addRow = (cells: InlineRun[][], isHeader: boolean) => {
    const tr = wEl(doc, "tr");
    if (isHeader) {
      const trPr = wEl(doc, "trPr");
      trPr.appendChild(wEl(doc, "tblHeader"));
      tr.appendChild(trPr);
    }
    for (let c = 0; c < colCount; c += 1) {
      const tc = wEl(doc, "tc");
      const tcPr = wEl(doc, "tcPr");
      const tcW = wEl(doc, "tcW");
      setWAttr(tcW, "w", String(colWidth));
      setWAttr(tcW, "type", "dxa");
      tcPr.appendChild(tcW);
      if (isHeader) {
        const shd = wEl(doc, "shd");
        setWAttr(shd, "val", "clear");
        setWAttr(shd, "color", "auto");
        setWAttr(shd, "fill", "F2F2F2");
        tcPr.appendChild(shd);
      }
      tc.appendChild(tcPr);
      const cellRuns = (cells[c] ?? []).map((run) =>
        isHeader ? { ...run, bold: true } : run,
      );
      tc.appendChild(
        buildStyledParagraph(
          doc,
          cellRuns.length ? cellRuns : [{ text: "" }],
          bodyStyleId,
        ),
      );
      tr.appendChild(tc);
    }
    tbl.appendChild(tr);
  };

  addRow(block.headers, true);
  for (const row of block.rows) addRow(row, false);
  return tbl;
}

function renderBlocksToOoxml(
  doc: Document,
  blocks: readonly AcademicBlock[],
  inspection: DocxTemplateInspection,
): Element[] {
  const { headingStyles, bodyStyleId } = inspection;
  const out: Element[] = [];
  for (const block of blocks) {
    switch (block.kind) {
      case "heading": {
        const styleId =
          block.level === 1
            ? (headingStyles.h1 ?? bodyStyleId)
            : block.level === 2
              ? (headingStyles.h2 ?? headingStyles.h1 ?? bodyStyleId)
              : block.level === 3
                ? (headingStyles.h3 ?? headingStyles.h2 ?? bodyStyleId)
                : (headingStyles.h4 ?? headingStyles.h3 ?? bodyStyleId);
        out.push(
          buildStyledParagraph(
            doc,
            block.runs.map((r) => ({ ...r, bold: r.bold ?? true })),
            styleId,
          ),
        );
        break;
      }
      case "paragraph":
        out.push(buildStyledParagraph(doc, block.runs, bodyStyleId));
        break;
      case "quote":
        out.push(
          buildStyledParagraph(
            doc,
            block.runs.map((r) => ({ ...r, italic: true })),
            bodyStyleId,
            { indentLeftTwips: 480, quoteBorder: true },
          ),
        );
        break;
      case "list-item":
        out.push(
          buildStyledParagraph(
            doc,
            [{ text: `${block.marker} ` }, ...block.runs],
            bodyStyleId,
            { indentLeftTwips: 360 },
          ),
        );
        break;
      case "code":
        out.push(
          buildStyledParagraph(
            doc,
            [{ text: block.lines.join("\n"), code: true }],
            bodyStyleId,
            { indentLeftTwips: 360 },
          ),
        );
        break;
      case "table":
        out.push(buildTableElement(doc, block, bodyStyleId));
        break;
      case "rule":
        out.push(buildStyledParagraph(doc, [{ text: "---" }], bodyStyleId));
        break;
    }
  }
  return out;
}

function normalizeSectionKey(text: string): string {
  return text
    .replace(/\s+/gu, "")
    .replace(/[·•.:：\-—_()（）[\]【】《》]/gu, "")
    .toLowerCase();
}

function stripChapterPrefix(text: string): string {
  return text
    .replace(/^第[一二三四五六七八九十百千万零\d]+[章回节篇]\s*/u, "")
    .replace(/^\d+(?:\.\d+)*\s*/u, "")
    .trim();
}

function extractSectionNumber(text: string): number | undefined {
  const token = chapterNumberTokenInText(text, "章回节");
  if (token) return parseChapterNumber(token);
  const leading = /^\s*(\d+)\b/u.exec(text);
  return leading?.[1] ? Number(leading[1]) : undefined;
}

function matchTemplateSection(
  title: string,
  sections: readonly DocxTemplateSection[],
  usedIndices: ReadonlySet<number>,
): DocxTemplateSection | undefined {
  const candidates = sections.filter(
    (section) => section.level === 1 && !usedIndices.has(section.index),
  );
  if (!candidates.length) return undefined;

  const targetExact = normalizeSectionKey(title);
  const targetStripped = normalizeSectionKey(stripChapterPrefix(title));
  const targetNum = extractSectionNumber(title);

  // 1. 完整标题精确匹配
  const exact = candidates.find(
    (item) => normalizeSectionKey(item.title) === targetExact,
  );
  if (exact) return exact;

  // 2. 去掉章号前缀后主题名匹配（例如 “第01章 绪论” <-> “第一章 绪论”）
  if (targetStripped) {
    const strippedMatch = candidates.find(
      (item) =>
        normalizeSectionKey(stripChapterPrefix(item.title)) === targetStripped,
    );
    if (strippedMatch) return strippedMatch;
  }

  // 3. 仅章号匹配（如 “第01章 绪论” <-> “第一章”）
  if (targetNum !== undefined) {
    const numMatch = candidates.find(
      (item) => extractSectionNumber(item.title) === targetNum,
    );
    if (numMatch) return numMatch;
  }

  return undefined;
}

function updateParagraphHeadingText(
  doc: Document,
  paragraph: Element,
  newTitle: string,
): void {
  const existingRun = paragraph.getElementsByTagNameNS(W_NS, "r")[0];
  const existingRPr = existingRun ? directChild(existingRun, "rPr") : undefined;

  for (const child of Array.from(paragraph.childNodes)) {
    if (child.nodeType !== 1) {
      paragraph.removeChild(child);
      continue;
    }
    const el = child as Element;
    const keep =
      el.namespaceURI === W_NS &&
      (el.localName === "pPr" ||
        el.localName === "bookmarkStart" ||
        el.localName === "bookmarkEnd");
    if (!keep) paragraph.removeChild(el);
  }
  appendRun(doc, paragraph, { text: newTitle }, existingRPr);
}

function isProtectedTemplateNode(node: Element): boolean {
  if (node.namespaceURI === W_NS && node.localName === "sectPr") return true;
  if (node.getElementsByTagNameNS(W_NS, "sectPr").length > 0) return true;
  if (isTocElement(node)) return true;
  return false;
}

function isInsideTocContainer(node: Node | null): boolean {
  let current: Node | null = node;
  while (current && current.nodeType === 1) {
    const el = current as Element;
    if (
      el.namespaceURI === W_NS &&
      (el.localName === "p" || el.localName === "sdt")
    ) {
      if (isTocElement(el)) return true;
    }
    if (el.namespaceURI === W_NS && el.localName === "body") break;
    current = current.parentNode;
  }
  return false;
}

function markTocFieldsDirty(doc: Document): boolean {
  let dirtyMarked = false;
  for (const fldChar of Array.from(
    doc.getElementsByTagNameNS(W_NS, "fldChar"),
  )) {
    if (fldChar.getAttributeNS(W_NS, "fldCharType") !== "begin") continue;
    if (isInsideTocContainer(fldChar.parentNode?.parentNode ?? null)) {
      setWAttr(fldChar, "dirty", "true");
      dirtyMarked = true;
    }
  }
  for (const fldSimple of Array.from(
    doc.getElementsByTagNameNS(W_NS, "fldSimple"),
  )) {
    const instr = fldSimple.getAttributeNS(W_NS, "instr") ?? "";
    if (/\bTOC\b/iu.test(instr)) {
      setWAttr(fldSimple, "dirty", "true");
      dirtyMarked = true;
    }
  }
  return dirtyMarked;
}

async function ensureUpdateFieldsSetting(zip: JSZip): Promise<void> {
  const existingSettings = await zip.file("word/settings.xml")?.async("string");
  if (existingSettings) {
    const settingsDoc = parseXml(existingSettings, "word/settings.xml");
    const root = settingsDoc.documentElement;
    const existing = Array.from(
      settingsDoc.getElementsByTagNameNS(W_NS, "updateFields"),
    )[0];
    if (existing) {
      setWAttr(existing, "val", "true");
    } else {
      const updateFields = wEl(settingsDoc, "updateFields");
      setWAttr(updateFields, "val", "true");
      root.appendChild(updateFields);
    }
    zip.file("word/settings.xml", serializeXml(settingsDoc, existingSettings));
    return;
  }

  zip.file(
    "word/settings.xml",
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<w:settings xmlns:w="${W_NS}"><w:updateFields w:val="true"/></w:settings>\n`,
  );

  const relsXml = await zip
    .file("word/_rels/document.xml.rels")
    ?.async("string");
  if (relsXml) {
    const relsDoc = parseXml(relsXml, "word/_rels/document.xml.rels");
    const rels = Array.from(relsDoc.getElementsByTagName("Relationship"));
    if (!rels.some((r) => r.getAttribute("Type") === SETTINGS_REL_TYPE)) {
      const usedIds = new Set(
        rels.map((r) => r.getAttribute("Id") ?? "").filter(Boolean),
      );
      let idx = rels.length + 1;
      while (usedIds.has(`rId${idx}`)) idx += 1;
      const rel = relsDoc.createElementNS(REL_NS, "Relationship");
      rel.setAttribute("Id", `rId${idx}`);
      rel.setAttribute("Type", SETTINGS_REL_TYPE);
      rel.setAttribute("Target", "settings.xml");
      relsDoc.documentElement.appendChild(rel);
      zip.file("word/_rels/document.xml.rels", serializeXml(relsDoc, relsXml));
    }
  }

  const ctXml = await zip.file("[Content_Types].xml")?.async("string");
  if (ctXml) {
    const ctDoc = parseXml(ctXml, "[Content_Types].xml");
    const overrides = Array.from(ctDoc.getElementsByTagName("Override"));
    if (
      !overrides.some(
        (ov) => ov.getAttribute("PartName") === "/word/settings.xml",
      )
    ) {
      const ov = ctDoc.createElementNS(CT_NS, "Override");
      ov.setAttribute("PartName", "/word/settings.xml");
      ov.setAttribute("ContentType", SETTINGS_CONTENT_TYPE);
      ctDoc.documentElement.appendChild(ov);
      zip.file("[Content_Types].xml", serializeXml(ctDoc, ctXml));
    }
  }
}

async function assertNotOverwritingTemplate(
  templatePath: string,
  outPath: string,
): Promise<void> {
  const norm = (value: string) =>
    process.platform === "win32" ? value.toLowerCase() : value;
  const resolvedTemplate = path.resolve(templatePath);
  const resolvedOut = path.resolve(outPath);
  if (norm(resolvedTemplate) === norm(resolvedOut)) {
    throw new Error("导出路径不能与原 Word 模板相同，请选择新的输出文件名");
  }
  const realTemplate = await realpath(resolvedTemplate).catch(
    () => resolvedTemplate,
  );
  const realOut = await realpath(resolvedOut).catch(() => resolvedOut);
  if (norm(realTemplate) === norm(realOut)) {
    throw new Error("导出路径不能与原 Word 模板相同，请选择新的输出文件名");
  }
}

/** 克隆原 `.docx` 模板并保样式回填 Markdown 章节（绝对不修改原模板文件）。 */
export async function fillDocxTemplate(
  input: FillDocxTemplateInput,
): Promise<FillDocxTemplateResult> {
  await assertNotOverwritingTemplate(input.templatePath, input.outPath);
  const inspection = await inspectDocxTemplate(input.templatePath);
  const { zip } = await openDocxZip(inspection.templatePath);
  const originalDocumentXml = await zip
    .file("word/document.xml")
    ?.async("string");
  if (!originalDocumentXml) {
    throw new Error("Word 模板缺少 word/document.xml");
  }

  const doc = parseXml(originalDocumentXml, "word/document.xml");
  const body = doc.getElementsByTagNameNS(W_NS, "body")[0];
  if (!body) throw new Error("Word 模板缺少 <w:body> 节点");

  const usedSectionIndices = new Set<number>();
  const details: FillDocxTemplateResult["details"] = [];
  const unmatchedAppends: Array<{
    title: string;
    blocks: AcademicBlock[];
  }> = [];

  let matchedCount = 0;
  let appendedCount = 0;

  // 第一遍：匹配模板内已存在的章节标题并保留原节点与前后结构定位
  const initialBodyChildren = directBodyChildren(body);
  const levelOneSections = inspection.sections.filter((s) => s.level === 1);
  const matchedEntries: Array<{
    headingElement: Element;
    stopBeforeElement: Element | null;
    chapterTitle: string;
    blocks: AcademicBlock[];
  }> = [];

  const findTrailingSectPr = (nodes: readonly Element[]): Element | null => {
    for (let i = nodes.length - 1; i >= 0; i -= 1) {
      const candidate = nodes[i];
      if (candidate && isWElement(candidate, "sectPr")) return candidate;
    }
    return null;
  };
  const trailingInitialSectPr = findTrailingSectPr(initialBodyChildren);

  for (const chapter of input.chapters) {
    const parsed = parseAcademicMarkdown(chapter.markdown);
    const title = parsed.title?.trim() || chapterTitle(chapter);
    const matched = matchTemplateSection(
      title,
      levelOneSections,
      usedSectionIndices,
    );
    if (!matched) {
      unmatchedAppends.push({ title, blocks: parsed.blocks });
      continue;
    }

    usedSectionIndices.add(matched.index);
    const headingElement = initialBodyChildren[matched.bodyIndex];
    if (!headingElement) {
      unmatchedAppends.push({ title, blocks: parsed.blocks });
      continue;
    }
    const nextSection = levelOneSections.find(
      (sec) => sec.index > matched.index,
    );
    const stopBeforeElement = nextSection
      ? (initialBodyChildren[nextSection.bodyIndex] ?? trailingInitialSectPr)
      : trailingInitialSectPr;

    matchedEntries.push({
      headingElement,
      stopBeforeElement,
      chapterTitle: title,
      blocks: parsed.blocks,
    });
    matchedCount += 1;
    details.push({
      chapterTitle: title,
      action: "matched",
      matchedSection: matched.title,
    });
  }

  // 对命中的模板章节原地保样式更新标题并替换可安全替换的占位正文
  for (const item of matchedEntries) {
    updateParagraphHeadingText(doc, item.headingElement, item.chapterTitle);
    const removable: Element[] = [];
    let cursor = item.headingElement.nextSibling;
    while (cursor && cursor !== item.stopBeforeElement) {
      if (
        cursor.nodeType === 1 &&
        !isProtectedTemplateNode(cursor as Element)
      ) {
        removable.push(cursor as Element);
      }
      cursor = cursor.nextSibling;
    }
    for (const node of removable) {
      body.removeChild(node);
    }

    const insertBeforeNode = item.headingElement.nextSibling;
    const contentNodes = renderBlocksToOoxml(doc, item.blocks, inspection);
    for (const node of contentNodes) {
      body.insertBefore(node, insertBeforeNode);
    }
  }

  // 对未命中的章节，统一追加在主体末尾 <w:sectPr> 之前
  if (unmatchedAppends.length > 0) {
    const trailingSectPr = findTrailingSectPr(directBodyChildren(body));

    for (const extra of unmatchedAppends) {
      const headingPara = buildStyledParagraph(
        doc,
        [{ text: extra.title, bold: true }],
        inspection.headingStyles.h1 ?? inspection.bodyStyleId,
      );
      body.insertBefore(headingPara, trailingSectPr);
      for (const node of renderBlocksToOoxml(doc, extra.blocks, inspection)) {
        body.insertBefore(node, trailingSectPr);
      }
      appendedCount += 1;
      details.push({
        chapterTitle: extra.title,
        action: "appended",
      });
    }
  }

  let tocMarkedDirty = false;
  if (inspection.hasToc) {
    tocMarkedDirty = markTocFieldsDirty(doc);
    await ensureUpdateFieldsSetting(zip);
  }

  zip.file("word/document.xml", serializeXml(doc, originalDocumentXml));
  const outBytes = await zip.generateAsync({
    type: "nodebuffer",
    compression: "DEFLATE",
    compressionOptions: { level: 6 },
  });

  await mkdir(path.dirname(input.outPath), { recursive: true });
  const tempPath = `${input.outPath}.${process.pid}.${randomUUID()}.tmp`;
  try {
    await writeFile(tempPath, outBytes);
    await replaceFile(tempPath, input.outPath);
  } catch (error) {
    await rm(tempPath, { force: true }).catch(() => undefined);
    throw error;
  }

  return {
    outPath: path.resolve(input.outPath),
    templatePath: inspection.templatePath,
    bytes: outBytes.length,
    chapters: input.chapters.length,
    matchedCount,
    appendedCount,
    preservedHeaders: inspection.headerCount,
    preservedFooters: inspection.footerCount,
    tocMarkedDirty,
    details,
  };
}

/** 从项目受控文稿目录读取当前或全部 Markdown 文稿并回填到已选 `.docx` 模板（写出到新文件）。 */
export async function exportAcademicTemplateDocx(input: {
  folder: string;
  directory?: string;
  templatePath: string;
  scope: "chapter" | "book";
  chapterPath?: string;
  outPath: string;
}): Promise<FillDocxTemplateResult> {
  const directory = input.directory ?? DEFAULT_MANUSCRIPT_DIR;
  const chapters: ExportChapter[] = [];
  if (input.scope === "chapter") {
    if (!input.chapterPath) throw new Error("导出当前文稿需要指定文件路径");
    const file = await readChapter(input.folder, input.chapterPath, directory);
    chapters.push({ name: path.basename(file.path), markdown: file.content });
  } else {
    const list = await listChapters(input.folder, directory);
    for (const info of list) {
      const file = await readChapter(input.folder, info.path, directory);
      chapters.push({ name: info.name, markdown: file.content });
    }
    if (!chapters.length) {
      throw new Error(`项目的 ${directory}/ 里还没有文稿可导出`);
    }
  }
  return fillDocxTemplate({
    templatePath: input.templatePath,
    chapters,
    outPath: input.outPath,
  });
}
