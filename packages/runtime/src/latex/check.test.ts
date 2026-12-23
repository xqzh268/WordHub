import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  attributeToIncluded,
  dropCopyOnlyErrors,
  mergeLatexIssues,
  toLatexIssues,
} from "./check.js";

const file = "chapters/6-test.tex";
const at = (line: number, relativePath = file) => ({ relativePath, line });
const error = (line: number, message: string, relativePath = file) => ({
  severity: "error" as const,
  message,
  location: at(line, relativePath),
});
const overfull = (width: string, range: string, line: number) => ({
  severity: "warning" as const,
  message: `Overfull \\hbox (${width}pt too wide) in paragraph at lines ${range}`,
  location: at(line),
});

describe("编译诊断整理", () => {
  it("保留错误与 10pt 以上的超宽，行号取段落开头", () => {
    expect(
      toLatexIssues([
        error(8, "! LaTeX Error: File `x' not found."),
        overfull("120.97", "12--15", 15),
        overfull("9.99", "20--21", 21),
        { severity: "warning", message: "Citation `a' undefined" },
      ]),
    ).toEqual([
      {
        file,
        line: 8,
        kind: "error",
        message: "LaTeX Error: File `x' not found.",
      },
      {
        file,
        line: 12,
        kind: "overfull",
        message: overfull("120.97", "12--15", 15).message,
        widthPt: 120.97,
      },
    ]);
  });

  it("去掉空文献库等与正文无关的消息；页眉的超宽不算在章节上", () => {
    expect(
      toLatexIssues([
        {
          severity: "error",
          message: "I found no \\citation commands---while reading file a.aux",
        },
        {
          severity: "warning",
          message: "errors were issued by BibTeX, but were ignored",
        },
        {
          severity: "warning",
          message:
            "Overfull \\hbox (30.0pt too wide) has occurred while \\output is active",
          location: at(40),
        },
      ]),
    ).toMatchObject([{ file: "", kind: "overfull", widthPt: 30 }]);
  });

  it("合并多轮排版的重复，同一行只留前三条错误", () => {
    const merged = mergeLatexIssues(
      toLatexIssues([
        overfull("50.1", "3--4", 4),
        overfull("50.2", "3--4", 4),
        ...["甲", "乙", "丙", "丁", "甲"].map((text) => error(9, text)),
        error(10, "丁"),
      ]),
    );
    expect(
      merged.map(({ line, message, widthPt }) => widthPt ?? [line, message]),
    ).toEqual([50.2, [9, "甲"], [9, "乙"], [9, "丙"], [10, "丁"]]);
  });
});

describe("问题归属", () => {
  let root: string;
  beforeEach(async () => {
    root = await realpath(await mkdtemp(path.join(os.tmpdir(), "wh-check-")));
    await mkdir(path.join(root, "chapters"));
    await writeFile(
      path.join(root, "main.tex"),
      "\\begin{document}\n\\include{chapters/6-test}\n正文\n\\end{document}\n",
    );
    await writeFile(path.join(root, file), "第一段\n\n末段\n\\emph{没有闭合\n");
  });
  afterEach(() => rm(root, { recursive: true, force: true }));

  it("报在 include 行的末段超宽和未闭合括号改回章节", async () => {
    const issues = toLatexIssues([
      {
        ...overfull("80", "3--2", 2),
        location: at(2, "main.tex"),
      },
      error(2, "File ended while scanning use of \\emph", "main.tex"),
      error(3, "Undefined control sequence", "main.tex"),
    ]);
    expect(
      (await attributeToIncluded(issues, root)).map((issue) => [
        issue.file,
        issue.line,
      ]),
    ).toEqual([
      [file, 3],
      [file, 4],
      ["main.tex", 3],
    ]);
  });

  it("项目里存在、只是没进临时副本的文件不算找不到", async () => {
    await writeFile(path.join(root, "data.csv"), "1");
    const issues = toLatexIssues([
      error(1, "LaTeX Error: File `data.csv' not found"),
      error(2, "LaTeX Error: File `figures/none.png' not found"),
    ]);
    expect(await dropCopyOnlyErrors(issues, root)).toEqual([issues[1]]);
  });
});
