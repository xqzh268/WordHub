import { describe, expect, it } from "vitest";
import { guardRowPlaceholders } from "./placeholder.js";

const guard = (source: string) => guardRowPlaceholders(source).source;

describe("表格行首的占位标记", () => {
  it.each([
    [
      "a & b \\\\\n[待补数据：帧率] & c \\\\",
      "a & b \\\\\n{[待补数据：帧率]} & c \\\\",
    ],
    ["a \\\\ % 注释\n  [待整理] & b", "a \\\\ % 注释\n  {[待整理]} & b"],
    ["\\midrule\n[待复跑] & b", "\\midrule\n{[待复跑]} & b"],
    ["a \\\\* [TODO] & b", "a \\\\* {[TODO]} & b"],
  ])("套上花括号：%s", (source, expected) => {
    expect(guard(source)).toBe(expected);
    // 再写一次不会重复套
    expect(guard(expected)).toBe(expected);
  });

  it.each([
    "a \\\\[2pt] b",
    "a \\\\[-0.5em] b",
    "a \\\\[\\baselineskip] b",
    "\\midrule[0.4pt] a",
    "正文里的 [待补引用：L-01] 不受影响",
    "a \\\\\n\\[ x = 1 \\]",
    "\\begin{table}[htbp]",
  ])("不改动：%s", (source) => {
    expect(guardRowPlaceholders(source)).toEqual({ source, changed: 0 });
  });
});
