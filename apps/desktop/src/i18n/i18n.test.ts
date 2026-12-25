import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { m, resolveLocale, setEnglishTables, setLocale, t } from "./core";
import {
  formatNumber,
  formatTime,
  formatTokens,
  formatUpdated,
  formatWords,
  joinList,
} from "./format";
import { rich } from "./rich";
import { chapterText, tm } from "./tm";

const ENGLISH = {
  保存: "Save",
  "第 {n} 章": "Chapter {n}",
  "{n} 条待确认": ["{n} item to confirm", "{n} items to confirm"],
  "{done} / {total} 步": ["{done} of {total} step", "{done} of {total} steps"],
  "{date}更新": "Updated {date}",
  "{time} 更新": "Updated {time}",
  "{n} 字": ["{n} word", "{n} words"],
  "共 {n} 项，<1>全部确认</1>": "<1>Confirm all</1> {n} items",
  "{a}：{b}": "{a}: {b}",
  写手: "Writer",
  目录: "Folder",
  "目录‹章节›": "Contents",
  撰写: "Drafting",
  写一章: "Write a chapter",
  "{label}已启动 · 预估{cost}美元": "{label} started · about USD {cost}",
  "权限被拒：{reason}": "Permission denied: {reason}",
  "本次费用暂无法预估。": "The cost can't be estimated.",
  "运行不设上限。": "No spending limit.",
  "请先{action}": "First, {action}",
} as const;
/** 后台的句子，占位符按顺序编号。 */
const MESSAGES = {
  "{0}共 {1} 字，达到约定（{2}）{3}":
    "{0} has {1} words, meeting the target ({2}){3}",
  "约 {0} 字": "about {0} words",
  "，由 {0} 字补写而来": ", expanded from {0}",
  "上下文较长，{0}（约 {1} → {2} token）":
    "Long context: {0} ({1} → {2} tokens)",
  已改用操作记录继续: "continuing from the action log",
  "模型不支持思考强度：{0}": "Unsupported reasoning effort: {0}",
  "没有这个服务商：{0}": "No such provider: {0}",
} as const;

beforeEach(() => {
  setEnglishTables(ENGLISH, MESSAGES);
  setLocale("en");
  vi.spyOn(console, "warn").mockImplementation(() => {});
});
afterEach(() => {
  setEnglishTables();
  setLocale("zh");
  vi.restoreAllMocks();
});

describe("t", () => {
  it("中文界面只代入参数", () => {
    setLocale("zh");
    expect(t("保存")).toBe("保存");
    expect(t("第 {n} 章", { n: 3 })).toBe("第 3 章");
  });

  it("英文按参数 n 选单复数，没有 n 时按第一个数字参数", () => {
    expect(t("{n} 条待确认", { n: 1 })).toBe("1 item to confirm");
    expect(t("{n} 条待确认", { n: "1,024" })).toBe("1,024 items to confirm");
    expect(t("{done} / {total} 步", { done: 1, total: 4 })).toBe("1 of 4 step");
    expect(t("{done} / {total} 步", { done: 2, total: 4 })).toBe(
      "2 of 4 steps",
    );
  });

  it("数字参数在英文里写千分位，中文照旧", () => {
    expect(t("{n} 条待确认", { n: 5200 })).toBe("5,200 items to confirm");
    expect(m("{n} 条待确认", { n: 5200 })).toBe("5200 条待确认");
    setLocale("zh");
    expect(t("{n} 条待确认", { n: 5200 })).toBe("5200 条待确认");
  });

  it("缺英文时显示中文并只提醒一次", () => {
    expect(t("没有译文 {n}", { n: 2 })).toBe("没有译文 2");
    expect(t("没有译文 {n}", { n: 3 })).toBe("没有译文 3");
    expect(console.warn).toHaveBeenCalledTimes(1);
  });

  it("同一个词按说明分译，说明从不显示", () => {
    expect(t("目录")).toBe("Folder");
    expect(t("目录‹章节›")).toBe("Contents");
    expect(t("收藏‹分类›")).toBe("收藏");
    setLocale("zh");
    expect(t("目录‹章节›")).toBe("目录");
  });

  it("参数里的花括号与美元符号照原样，空值不显示", () => {
    expect(t("第 {n} 章", { n: "{n}$&" })).toBe("Chapter {n}$&");
    expect(t("第 {n} 章", { n: undefined })).toBe("Chapter ");
  });

  it("m 始终是中文，显示处再翻", () => {
    const label = m("保存");
    expect(label).toBe("保存");
    expect(t(label)).toBe("Save");
    expect(m("第 {n} 章", { n: 3 })).toBe("第 3 章");
  });
});

describe("rich", () => {
  const html = (params: { n: number | string }) =>
    renderToStaticMarkup(
      createElement(
        "p",
        null,
        rich(
          "共 {n} 项，<1>全部确认</1>",
          [(text) => createElement("button", null, text)],
          params,
        ),
      ),
    );

  it("标签随语序走，参数里的尖括号不当标签", () => {
    expect(html({ n: 3 })).toBe("<p><button>Confirm all</button> 3 items</p>");
    expect(html({ n: "<1>x</1>" })).toContain("&lt;1&gt;x&lt;/1&gt; items");
    setLocale("zh");
    expect(html({ n: 3 })).toBe("<p>共 3 项，<button>全部确认</button></p>");
  });
});

describe("tm", () => {
  it("中文界面原样返回", () => {
    setLocale("zh");
    expect(tm("第十三章共 4,759 字，达到约定（约 5,000 字）")).toBe(
      "第十三章共 4,759 字，达到约定（约 5,000 字）",
    );
  });

  it("匹配句式，占位符里的内容与章号再翻一次", () => {
    expect(tm("保存")).toBe("Save");
    expect(tm("第十三章共 4,759 字，达到约定（约 5,000 字）")).toBe(
      "Chapter 13 has 4,759 words, meeting the target (about 5,000 words)",
    );
    expect(
      tm("第三章共 900 字，达到约定（约 800 字），由 500 字补写而来"),
    ).toBe(
      "Chapter 3 has 900 words, meeting the target (about 800 words), expanded from 500",
    );
    expect(tm("上下文较长，已改用操作记录继续（约 12.3 万 → 800 token）")).toBe(
      "Long context: continuing from the action log (123K → 800 tokens)",
    );
    expect(tm("写一章已启动 · 预估0.0044美元")).toBe(
      "Write a chapter started · about USD 0.0044",
    );
  });

  it("几句拼在一起时逐句翻，认不出的那句留中文", () => {
    expect(tm("本次费用暂无法预估。运行不设上限。")).toBe(
      "The cost can't be estimated. No spending limit.",
    );
    expect(tm("没有这个服务商：甲；没有这个服务商：乙")).toBe(
      "No such provider: 甲; No such provider: 乙",
    );
    expect(tm("运行不设上限。这句没有译文。")).toBe(
      "No spending limit. 这句没有译文。",
    );
    expect(tm("写手 · 撰写")).toBe("Writer · Drafting");
  });

  it("固定文字多的句式优先，光靠标点的句式不参与", () => {
    expect(tm("模型不支持思考强度：max")).toBe(
      "Unsupported reasoning effort: max",
    );
    expect(tm("裴照：你来了")).toBe("裴照：你来了");
  });

  it("原因里带句号时仍能整句匹配；都对不上就原样返回", () => {
    expect(tm("权限被拒：甲。乙没有译文")).toBe(
      "Permission denied: 甲。乙没有译文",
    );
    expect(tm("他推开了坊门")).toBe("他推开了坊门");
    expect(tm("Connection reset")).toBe("Connection reset");
  });

  it("章名只换章号", () => {
    expect(chapterText("第三章 坊门")).toBe("Chapter 3 坊门");
    expect(chapterText("第12章")).toBe("Chapter 12");
    expect(chapterText("第三章节奏")).toBe("第三章节奏");
    expect(chapterText("保存")).toBe("保存");
  });
});

describe("界面语言", () => {
  it("跟随系统时只有中文系统用中文", () => {
    expect(resolveLocale("system", "zh-TW")).toBe("zh");
    expect(resolveLocale("system", "en-US")).toBe("en");
    expect(resolveLocale("zh", "en-US")).toBe("zh");
    expect(resolveLocale("en", "zh-CN")).toBe("en");
  });
});

describe("数字与日期", () => {
  const now = new Date(2026, 9, 21, 15, 30).getTime();
  const today = new Date(2026, 9, 21, 9, 5).getTime();
  const earlier = new Date(2026, 9, 3, 9, 5).getTime();

  it("中文写法不变", () => {
    setLocale("zh");
    expect(formatUpdated(today, now)).toBe("09:05 更新");
    expect(formatUpdated(earlier, now)).toBe("10月3日更新");
    expect(formatTokens(9_999)).toBe("9999");
    expect(formatTokens(123_400)).toBe("12.3 万");
    expect(joinList(["甲", "乙"])).toBe("甲、乙");
  });

  it("英文按英文习惯", () => {
    expect(formatUpdated(today, now)).toBe("Updated 09:05");
    expect(formatUpdated(earlier, now)).toBe("Updated Oct 3");
    expect(formatTime(new Date(2026, 9, 21, 0, 5))).toBe("00:05");
    expect(formatNumber(12_345)).toBe("12,345");
    expect(formatTokens(3960)).toBe("3,960");
    expect(formatTokens(123_400)).toBe("123.4K");
    expect(joinList(["甲", "乙"])).toBe("甲, 乙");
  });

  it("字数带单位", () => {
    expect(formatWords(1)).toBe("1 word");
    setLocale("zh");
    expect(formatWords(4759)).toBe("4,759 字");
  });
});
