import { describe, expect, it } from "vitest";
import { textLang } from "./lang";

describe("textLang", () => {
  it("英文段落按英文排版，夹少量中文仍算英文", () => {
    expect(textLang("Attention relates different positions.")).toBe("en");
    expect(
      textLang("The word 渡 appears on the back of the pawn ticket."),
    ).toBe("en");
  });

  it("中文里夹英文、以及太短的内容沿用界面语言", () => {
    expect(textLang("用 Transformer 和 attention 写第三章")).toBeUndefined();
    expect(textLang("DeepSeek V4")).toBeUndefined();
    expect(textLang("")).toBeUndefined();
  });
});
