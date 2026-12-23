import { expect, it } from "vitest";
import { contextCompactedNotice } from "./compaction.js";

it("压缩说明写明前后大小与方式", () => {
  expect(
    contextCompactedNotice({
      method: "summary",
      beforeTokens: 96_012,
      afterTokens: 18_000,
      summary: "要点",
    }),
  ).toEqual({
    text: "上下文较长，已把前面的查阅整理成要点继续（约 9.6 万 → 1.8 万 token）",
    detail: "要点",
  });
  expect(
    contextCompactedNotice({
      method: "fallback",
      beforeTokens: 100_000,
      afterTokens: 6000,
    }),
  ).toEqual({
    text: "上下文较长，已改用操作记录继续（约 10 万 → 6000 token）",
  });
});
