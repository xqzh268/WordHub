import { describe, expect, it } from "vitest";
import { chapterLengthNotice } from "./chapter-length.js";

const path = "chapters/第十三章.md";

describe("章节字数说明", () => {
  it.each([
    [
      { words: 2205, target: 5000, part: 3, parts: 11, status: "expanding" },
      "第十三章现有 2,205 字，目标约 5,000 字，正在补写第 3 段，共 11 段",
      undefined,
    ],
    [
      { words: 4686, target: 5000, from: 2205, status: "met" },
      "第十三章共 4,686 字，达到约定（约 5,000 字），由 2,205 字补写而来",
      undefined,
    ],
    [
      { words: 4387, target: 5000, status: "met" },
      "第十三章共 4,387 字，达到约定（约 5,000 字）",
      undefined,
    ],
    [
      {
        words: 3900,
        target: 5000,
        from: 2205,
        status: "short",
        reason: "已补写一遍",
      },
      "第十三章共 3,900 字，仍少于约定的约 5,000 字（已补写一遍）",
      "warn",
    ],
    [
      { words: 3900, min: 4000, target: 4000, status: "short" },
      "第十三章共 3,900 字，仍少于约定的 4,000 字",
      "warn",
    ],
    [
      { words: 6500, max: 5000, target: 5000, status: "over" },
      "第十三章共 6,500 字，超过约定的 5,000 字以内",
      "warn",
    ],
    [
      { words: 4100, min: 4000, target: 4000, status: "met" },
      "第十三章共 4,100 字，达到约定（不少于 4,000 字）",
      undefined,
    ],
    [
      {
        words: 4100,
        min: 3000,
        max: 5000,
        target: 4000,
        status: "met",
      },
      "第十三章共 4,100 字，达到约定（3,000 到 5,000 字）",
      undefined,
    ],
  ])("%o", (payload, text, tone) => {
    expect(chapterLengthNotice({ path, ...payload })).toEqual({
      text,
      ...(tone ? { tone } : {}),
    });
  });

  it("没有章号时用文件名，字段缺失或类型不对时不抛错", () => {
    expect(
      chapterLengthNotice({
        path: "chapters/楔子.md",
        words: 600,
        target: 600,
        status: "met",
      }).text,
    ).toBe("楔子 共 600 字，达到约定（约 600 字）");
    for (const payload of [
      {},
      { path: 3, words: "x", min: null, status: 1, reason: {} },
      { path: "chapters/第零章.md", status: "met" },
    ])
      expect(chapterLengthNotice(payload).text).toContain("章");
  });
});
