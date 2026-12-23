import { describe, expect, it } from "vitest";
import { latexCheckedNotice, ledgerCheckedNotice } from "./quality.js";

const chapter = "chapters/5-implementation.tex";
const overfull = {
  file: chapter,
  line: 12,
  kind: "overfull" as const,
  message: "Overfull \\hbox (120.97pt too wide)",
  widthPt: 120.97,
};
const templateError = {
  file: "ustcsetup.tex",
  line: 3,
  kind: "error" as const,
  message: "Undefined control sequence",
};
const checked = { chapter, round: 0, issues: [], otherIssues: [] };

describe("编译检查说明", () => {
  it("干净、已交给编辑、两轮后仍有问题", () => {
    expect(latexCheckedNotice({ ...checked, status: "clean" })).toEqual({
      text: "第 5 章可以编译，没有超宽内容",
    });
    const issues = [overfull, { ...overfull, line: 20 }];
    expect(latexCheckedNotice({ ...checked, status: "issues", issues })).toEqual(
      {
        text: "第 5 章还有 2 处排版问题，已交给编辑修正",
        detail: `${chapter}:12 内容超出版心 121pt\n${chapter}:20 内容超出版心 121pt`,
      },
    );
    expect(
      latexCheckedNotice({
        ...checked,
        status: "issues",
        round: 2,
        issues: [overfull],
      }),
    ).toMatchObject({ text: "第 5 章修正两轮后仍有 1 处问题", tone: "warn" });
  });

  it("跳过和修正失败写明原因", () => {
    expect(
      latexCheckedNotice({
        ...checked,
        status: "skipped",
        reason: "项目尚未被信任",
      }),
    ).toEqual({ text: "没有检查编译：项目尚未被信任", tone: "warn" });
    expect(
      latexCheckedNotice({
        ...checked,
        status: "issues",
        round: 1,
        reason: "修正任务失败：额度用尽",
        issues: [overfull],
      }),
    ).toMatchObject({
      text: "第 5 章排版修正没有完成，仍有 1 处问题",
      tone: "warn",
      detail: expect.stringContaining("额度用尽"),
    });
  });

  it("只有模板出错时提醒作者，不说已交给编辑", () => {
    const shown = latexCheckedNotice({
      ...checked,
      status: "issues",
      otherIssues: [templateError],
    });
    expect(shown).toMatchObject({
      text: "第 5 章没有发现问题，但其他文件有 1 处问题，需要你处理",
      tone: "warn",
      detail: "其他文件：\nustcsetup.tex:3 Undefined control sequence",
    });
  });
});

describe("台账说明", () => {
  it("按结果给出一行说明", () => {
    expect(
      ledgerCheckedNotice({ chapter, status: "synced", added: 18 }).text,
    ).toBe("台账已同步：新增 18 条");
    expect(
      ledgerCheckedNotice({
        chapter,
        status: "partial",
        missing: ["C-28", "C-29"],
      }),
    ).toEqual({
      text: "台账仍缺 2 个编号",
      tone: "warn",
      detail: `章节：${chapter}\n仍缺：C-28、C-29`,
    });
    expect(ledgerCheckedNotice({ status: "clean" })).toEqual({
      text: "台账没有缺漏",
    });
    expect(ledgerCheckedNotice({ status: "failed" }).tone).toBe("warn");
  });
});
