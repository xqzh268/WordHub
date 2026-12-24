import { describe, expect, it } from "vitest";
import { contextLimits } from "../context/window.js";
import { countWords } from "../editor/checks.js";
import {
  acceptPart,
  contextBudget,
  partPrompt,
  partWords,
  splitDraft,
} from "./expand.js";

const paragraph = (index: number, words = 100) =>
  `${index}`.padStart(3, "0") + "雨".repeat(words - 4) + "停。";

describe("切段", () => {
  it("按字数均匀切开，标题单独保留，段落次序与内容不变", () => {
    const paragraphs = Array.from({ length: 24 }, (_, i) => paragraph(i));
    const { title, parts } = splitDraft(
      `# 第三章 雨夜\r\n\r\n${paragraphs.join("\n\n")}\n`,
      5000,
    );
    expect(title).toBe("# 第三章 雨夜");
    expect(parts).toHaveLength(11);
    expect(parts.join("\n\n")).toBe(paragraphs.join("\n\n"));
    for (const part of parts) expect([200, 300]).toContain(countWords(part));
  });

  it("目标不大时也至少切三段；单换行也算分段，没有标题不报错", () => {
    const paragraphs = Array.from({ length: 6 }, (_, i) => paragraph(i));
    const { title, parts } = splitDraft(paragraphs.join("\n"), 600);
    expect(title).toBe("");
    expect(parts.map(countWords)).toEqual([200, 200, 200]);
  });

  it("段落比段数少时丢弃空桶", () => {
    const { parts } = splitDraft(
      `# 第三章\n\n${paragraph(1)}\n\n${paragraph(2)}`,
      5000,
    );
    expect(parts).toEqual([paragraph(1), paragraph(2)]);
    expect(splitDraft("# 第三章\n", 5000).parts).toEqual([]);
  });

  it("很长的段落自成一段，不拆开也不丢失", () => {
    const paragraphs = [paragraph(1), paragraph(2, 3000), paragraph(3)];
    const { parts } = splitDraft(paragraphs.join("\n\n"), 5000);
    expect(parts).toEqual(paragraphs);
  });
});

describe("每段字数", () => {
  const base = { target: 5000, parts: 10, done: 0, written: 0, current: 200 };
  it("平分剩余篇幅，前面写少了后面多分，但不超过平均的一倍半", () => {
    expect(partWords(base)).toBe(500);
    expect(partWords({ ...base, done: 5, written: 2000 })).toBe(600);
    expect(partWords({ ...base, done: 9, written: 3000 })).toBe(750);
  });
  it("不少于这一段的现稿", () => {
    expect(partWords({ ...base, current: 900 })).toBe(900);
    expect(partWords({ ...base, done: 9, written: 6000 })).toBe(200);
  });
});

describe("提示", () => {
  it("次序固定，已扩写的部分只往后接，前缀不变", () => {
    const parts = ["甲来了。", "乙走了。", "丙笑了。"];
    const draft = `# 第三章\n\n${parts.join("\n\n")}\n`;
    const prompt = (written: string[]) =>
      partPrompt({ draft, target: 5000, parts, written, words: 450 });
    const second = prompt(["甲推门进来。"]);
    const third = prompt(["甲推门进来。", "乙转身走了。"]);
    const order = [
      "要扩写到约 5000 字，分 3 段依次扩写",
      "全章现稿",
      "已扩写好的部分：\n\n甲推门进来。",
      "现在扩写第 2 段，约 450 字。这一段的现稿是：\n\n乙走了。",
      "要求：",
    ].map((text) => second.indexOf(text));
    expect(order).not.toContain(-1);
    expect(order).toEqual([...order].sort((a, b) => a - b));
    expect(third.startsWith(second.slice(0, order[3]!).trimEnd())).toBe(true);
  });
});

describe("校验输出", () => {
  it.each([
    ["  \n雨下得很大。\n", "雨下得很大。"],
    ["# 第三章\n\n雨下得很大。", "雨下得很大。"],
    ["```markdown\n# 第三章\n雨下得很大。\n```", "雨下得很大。"],
  ])("去掉空白、标题与围栏：%j", (reply, text) => {
    expect(acceptPart(reply, "雨。")).toBe(text);
  });
  it("写得比现稿短时用现稿，空的算失败", () => {
    expect(acceptPart("雨。", "雨下得很大。")).toBe("雨下得很大。");
    for (const reply of ["", " \n", "# 第三章", "```\n```"])
      expect(() => acceptPart(reply, "雨。")).toThrow("没有写出正文");
  });
});

describe("窗口预算", () => {
  // 约 4,000 字的现稿，含标点 4,600 字符
  const parts = Array.from({ length: 11 }, () => `${"雨".repeat(417)}。`);
  const input = {
    systemPrompt: "写".repeat(1500),
    draft: parts.join("\n\n"),
    parts,
    target: 5000,
  };
  it("32K 窗口缩小资料，最后一段请求连同输出仍放得下", () => {
    const window = { contextWindow: 32_768, maxOutputTokens: 8192 };
    const budget = contextBudget(window, input);
    expect(budget).toBeGreaterThan(4000);
    expect(budget).toBeLessThan(contextLimits(window).initialTokens);
    const prompt = partPrompt({
      ...input,
      written: parts.slice(1).map((part) => part + "风".repeat(120)),
      words: 450,
    });
    // 每个字符都按一个 token 算
    expect(
      input.systemPrompt.length + budget * 2 + prompt.length + 8192,
    ).toBeLessThanOrEqual(window.contextWindow);
  });
  it("大窗口与写手的预算一致，放不下时为零", () => {
    const large = { contextWindow: 200_000, maxOutputTokens: 32_000 };
    expect(contextBudget(large, input)).toBe(
      contextLimits(large).initialTokens,
    );
    expect(
      contextBudget({ contextWindow: 16_000, maxOutputTokens: 8192 }, input),
    ).toBe(0);
  });
});
