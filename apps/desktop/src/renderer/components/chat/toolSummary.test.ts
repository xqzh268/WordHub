import { describe, expect, it } from "vitest";
import type { ToolStep } from "../../state/types";
import { summarizeTools } from "./toolSummary";

const step = (
  label: string,
  status: ToolStep["status"] = "done",
  target?: string,
): ToolStep => ({
  id: `${label}${target}`,
  name: label,
  label,
  status,
  target,
});

describe("summarizeTools", () => {
  it("运行中写明当前这一步和已完成的步数", () => {
    expect(
      summarizeTools([
        step("读取文档", "done", "第一章.md"),
        step("读取文档", "running", "第二章.md"),
      ]),
    ).toEqual({
      status: "running",
      text: "正在读取文档 第二章.md · 已完成 1 步",
    });
  });

  it("结束后按类别计数，只有一步时写明对象", () => {
    expect(summarizeTools([step("读取文档", "done", "第一章.md")]).text).toBe(
      "读取文档 第一章.md",
    );
    expect(
      summarizeTools([step("读取文档"), step("检索对话记录"), step("读取文档")])
        .text,
    ).toBe("读取文档 2 次 · 检索对话记录");
  });

  it("类别太多时合并，部分失败单独说明，全部失败才标为失败", () => {
    const many = summarizeTools([
      step("甲"),
      step("乙"),
      step("丙", "error"),
      step("丁"),
    ]);
    expect(many).toEqual({
      status: "done",
      text: "甲 · 乙 · 丙 · 等 4 步 · 1 次未成功",
    });
    expect(
      summarizeTools([step("甲", "error"), step("乙", "error")]).status,
    ).toBe("error");
  });
});
