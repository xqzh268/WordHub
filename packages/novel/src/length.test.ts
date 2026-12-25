import { describe, expect, it } from "vitest";
import { parseChapterLength } from "./length.js";

const about = (target: number) => ({ target });
const atLeast = (min: number) => ({ min, target: min });
const atMost = (max: number) => ({ max, target: max });
const range = (min: number, max: number) => ({
  min,
  max,
  target: (min + max) / 2,
});

describe("章节字数约定", () => {
  it.each([
    // 数字写法
    ["写第三章，3000字", about(3000)],
    ["写第三章,3000字", about(3000)],
    ["写第三章五千字", about(5000)],
    ["3,000 字", about(3000)],
    ["３０００字", about(3000)],
    ["5千字", about(5000)],
    ["1.5万字", about(15000)],
    ["1万2千字", about(12000)],
    ["五千个字", about(5000)],
    ["两千五百字", about(2500)],
    ["两千五字", about(2500)],
    ["三千零五十字", about(3050)],
    ["一万二千字", about(12000)],
    ["一万二字", about(12000)],
    ["五〇〇〇字", about(5000)],
    ["一万字", about(10000)],
    ["五千来字", about(5000)],
    ["五千多字", about(5000)],
    // 语义
    ["每章五千字左右", about(5000)],
    ["大概写约 4000 字", about(4000)],
    ["不少于四千字", atLeast(4000)],
    ["至少写三千字", atLeast(3000)],
    ["三千字以上", atLeast(3000)],
    ["不要少于三千字", atLeast(3000)],
    ["两千字以内", atMost(2000)],
    ["不超过3000字", atMost(3000)],
    ["不要超过3000字", atMost(3000)],
    ["最多三千字", atMost(3000)],
    ["控制在 3000 字以内", atMost(3000)],
    ["控制在三千字左右", about(3000)],
    ["三千到五千字", range(3000, 5000)],
    ["3000-5000字", range(3000, 5000)],
    ["三千至五千字", range(3000, 5000)],
    ["三千字到五千字", range(3000, 5000)],
    ["三到五千字", range(3000, 5000)],
    ["1.5-2万字", range(15000, 20000)],
    ["四五千字", range(4000, 5000)],
    ["不少于三千字，不超过五千字", range(3000, 5000)],
    // 多个数取最后一个有效的
    ["三千字太短了，写到五千字", about(5000)],
    ["写到五千字左右，三千字太短了", about(5000)],
    ["目前三千字，改成五千字", about(5000)],
    ["第一段写600字，全章三千字", about(3000)],
    // 看着像局部或否定，其实不是
    ["目前写五千字就好", about(5000)],
    ["和以前一样五千字", about(5000)],
    ["写广场上的决斗五千字", about(5000)],
    ["特别注意写到五千字", about(5000)],
    ["现阶段五千字", about(5000)],
  ])("%s", (text, expected) => {
    expect(parseChapterLength(text)).toEqual(expected);
  });

  it.each([
    "写第三章",
    "第三千章",
    // 局部字数
    "开头八百字要抓人",
    "结尾写 600 字",
    "第一段500字",
    "每段六百字",
    "这段写一千字",
    "前 800 字写环境",
    "前两千字不要出现反派",
    "摘要500字",
    "简介：六百字",
    "写一段800字的雨景",
    "写一份500字的简介",
    "写600字摘要",
    "对白一千字",
    "每场一千字",
    "第二场场面一千字",
    "每3000字一个高潮",
    // 评价与否定
    "三千字太短了",
    "五千字不够",
    "不要五千字",
    "别写五千字",
    // 超出范围或数不出来
    "300字",
    "五万字",
    "十万字",
    "二十一万字",
    "几千字",
    "上万字",
  ])("不算：%s", (text) => {
    expect(parseChapterLength(text)).toBeUndefined();
  });

  it("很长的数字串不会拖慢解析", () => {
    const started = Date.now();
    parseChapterLength("1".repeat(5000));
    expect(Date.now() - started).toBeLessThan(1000);
  });
});

describe("英文的字数约定", () => {
  it.each([
    ["Write chapter 3, about 3,000 words", { target: 3000 }],
    [
      "Every chapter should run 2,000 to 3,000 words",
      { min: 2000, max: 3000, target: 2500 },
    ],
    ["at least 4k words", { min: 4000, target: 4000 }],
    [
      "a 5000-word chapter, no more than 6000 words",
      { max: 6000, target: 6000 },
    ],
  ])("%s", (text, length) => {
    expect(parseChapterLength(text)).toEqual(length);
  });

  it.each([
    "write a 600 word summary",
    "the first 800 words drag",
    "a 90,000 word novel",
    "chapter 3000",
  ])("不算：%s", (text) => {
    expect(parseChapterLength(text)).toBeUndefined();
  });
});
