import { describe, expect, it } from "vitest";
import { contextLimits } from "./window.js";

describe("按模型窗口分配输入", () => {
  it.each([
    [1_000_000, 64_000, 936_000, 40_000, 200_000],
    [200_000, 64_000, 160_000, 20_000, 120_000],
    [128_000, 8192, 119_808, 12_800, 89_856],
    [64_000, 64_000, 51_200, 12_000, 38_400],
    [32_000, 8192, 23_808, 9523, 17_856],
    [16_000, 8192, 8000, 3200, 6000],
  ])(
    "窗口 %i、最大输出 %i",
    (contextWindow, maxOutputTokens, inputLimit, initialTokens, compactAt) => {
      expect(contextLimits({ contextWindow, maxOutputTokens })).toEqual({
        inputLimit,
        initialTokens,
        compactAt,
      });
    },
  );
});
