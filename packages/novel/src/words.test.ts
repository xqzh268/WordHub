import { describe, expect, it } from "vitest";
import { countWords } from "./words.js";

describe("countWords", () => {
  it.each([
    ["暮鼓三百声，坊门次第而闭。", 11],
    ["The night isn't over — state-of-the-art, 2026.", 6],
    ["用 Transformer 写第3章", 6],
    ["共 12,345.6 元，合 1,2,3 项", 6],
    ["café naïve — ‘twas", 3],
    ["——……!? ", 0],
    ["", 0],
  ])("%s → %i", (text, words) => {
    expect(countWords(text)).toBe(words);
  });
});
