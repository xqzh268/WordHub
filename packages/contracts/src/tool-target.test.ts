import { describe, expect, it } from "vitest";
import { toolTarget } from "./tool-target.js";

describe("toolTarget", () => {
  it("查找类给出查询词，读写类给出路径", () => {
    expect(toolTarget({ query: "木匣", path: "src" })).toBe("“木匣”");
    expect(toolTarget({ path: "chapters/第一章.md" })).toBe(
      "chapters/第一章.md",
    );
    expect(toolTarget({ seq: 12, offset: 0 })).toBe("第 12 条");
    expect(toolTarget({ referenceId: "ref-1", chapterId: "0003" })).toBe(
      "0003",
    );
  });

  it("没有对象时省略，过长时截断", () => {
    for (const args of [undefined, null, "x", {}, { path: "." }, { path: 3 }])
      expect(toolTarget(args)).toBeUndefined();
    expect(toolTarget({ path: "a".repeat(200) })).toHaveLength(81);
  });
});
