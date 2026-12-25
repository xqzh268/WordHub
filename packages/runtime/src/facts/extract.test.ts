import type { AliasLink, NovelFact } from "@wordhub/contracts";
import { describe, expect, it } from "vitest";
import {
  ACADEMIC_SYSTEM_PROMPT,
  buildCollectRequest,
  hasBody,
  knownNames,
  knownRelations,
  NOVEL_SYSTEM_PROMPT,
  parseFacts,
} from "./extract.js";

const item = {
  kind: "event",
  subject: "夜渡三河口",
  statement: "裴照夜渡三河口",
  quote: "裴照夜里渡了河",
};
const fact = (value: Partial<NovelFact>): NovelFact => ({
  id: "f1",
  kind: "character_state",
  subject: "裴照",
  statement: "裴照受伤",
  chapter: "chapters/第一章.md",
  quote: "裴照左手中了一刀",
  status: "proposed",
  proposedAt: "t",
  ...value,
});

describe("解析整理结果", () => {
  it("容忍代码围栏、前后多余文字与外层对象", () => {
    const json = JSON.stringify([item]);
    for (const text of [
      json,
      `\`\`\`json\n${json}\n\`\`\``,
      `读完了[第一章]，结果如下：\n${json}\n以上[共 1 条]。`,
      `{"facts":${json}}`,
    ])
      expect(parseFacts(text)?.facts).toMatchObject([item]);
  });

  it("不是数组、被截断时返回 undefined；空数组是有效结果", () => {
    for (const text of ["", "没有可记的", "[1, 2]", '[{"kind":"event",'])
      expect(parseFacts(text)).toBeUndefined();
    expect(parseFacts("[]")).toEqual({ facts: [], malformed: 0 });
  });

  it("缺字段或类别不对的单条丢掉，其余照收", () => {
    const parsed = parseFacts(
      JSON.stringify([
        item,
        { ...item, kind: "情节" },
        { ...item, quote: 3 },
        "x",
        { ...item, subject: " " },
      ]),
    );
    expect(parsed?.facts).toHaveLength(1);
    expect(parsed?.malformed).toBe(4);
  });

  it("补上 LaTeX 命令漏写的反斜杠，写对的不动", () => {
    const parse = (quote: string) =>
      parseFacts(
        `[{"kind":"term","subject":"a","statement":"b","quote":"${quote}"}]`,
      )?.facts[0]?.quote;
    expect(parse(String.raw`取 $\alpha=1$ 时`)).toBe(
      String.raw`取 $\alpha=1$ 时`,
    );
    expect(parse(String.raw`取 $\\alpha=1$ 与 \gamma`)).toBe(
      String.raw`取 $\alpha=1$ 与 \gamma`,
    );
  });
});

describe("整理请求", () => {
  const base = {
    kind: "novel" as const,
    chapter: "chapters/第一章.md",
    first: true,
    names: ["裴照（又叫：裴校尉）"],
    relations: ["裴照 →追查→ 老秦"],
    terms: ["质库"],
    recorded: [fact({})],
    window: { contextWindow: 200_000, maxOutputTokens: 8192 },
  };

  it("放得下时一次读完，带上已知人物、专名与本章已记下的", () => {
    const { prompt, rest, systemPrompt } = buildCollectRequest({
      ...base,
      text: "裴照夜里渡了河。",
    });
    expect(rest).toBe("");
    expect(systemPrompt).toBe(NOVEL_SYSTEM_PROMPT);
    for (const text of [
      "裴照（又叫：裴校尉）",
      "裴照 →追查→ 老秦",
      "质库",
      "character_state｜裴照｜裴照受伤",
      "裴照夜里渡了河。",
    ])
      expect(prompt).toContain(text);
    expect(prompt).not.toContain("篇幅较长");
  });

  it("超过模型窗口时在段落处切开，拼起来仍是全文", () => {
    const text = Array.from(
      { length: 60 },
      (_, index) => `第${index}段，${"雨".repeat(200)}。\n`,
    ).join("");
    const window = { contextWindow: 16_000, maxOutputTokens: 4096 };
    let rest = text;
    let joined = "";
    let count = 0;
    while (rest) {
      const next = buildCollectRequest({
        ...base,
        window,
        first: count === 0,
        text: rest,
      });
      const part = /【正文】\n([\s\S]*)\n【正文结束】/u.exec(next.prompt)![1]!;
      expect(part.endsWith("。\n")).toBe(true);
      expect(next.prompt).toContain("篇幅较长");
      expect(next.prompt.length + next.systemPrompt.length).toBeLessThan(
        16_000 - 4096,
      );
      joined += part;
      rest = next.rest;
      count += 1;
    }
    expect(joined).toBe(text);
    expect(count).toBeGreaterThan(1);
  });

  it("学术项目用另一套提示词", () => {
    const { prompt, systemPrompt } = buildCollectRequest({
      ...base,
      kind: "academic",
      text: "本文基于注意力机制。",
    });
    expect(systemPrompt).toBe(ACADEMIC_SYSTEM_PROMPT);
    expect(prompt).toContain("【已知概念】");
  });
});

describe("已知人物", () => {
  const alias = (value: Partial<AliasLink>): AliasLink => ({
    id: "a1",
    alias: "黑衣人",
    canonical: "萧某",
    at: "t",
    ...value,
  });
  const facts = [
    fact({ subject: "黑衣人" }),
    fact({ kind: "relation", subject: "裴照", object: "萧某" }),
    fact({ subject: "张三", status: "rejected" }),
    fact({ kind: "term", subject: "质库" }),
  ];
  const position = new Map([
    ["一", 0],
    ["二", 1],
  ]);

  it("合并别名；要到后面才揭晓的仍分开列；驳回的不算", () => {
    const names = (aliases: AliasLink[], upTo: number) =>
      knownNames(facts, aliases, { kind: "novel", position, upTo });
    expect(names([alias({})], 0)).toEqual(["萧某（又叫：黑衣人）", "裴照"]);
    expect(names([alias({ chapter: "二" })], 0)).toEqual([
      "黑衣人",
      "裴照",
      "萧某",
    ]);
    expect(names([alias({ chapter: "二" })], 1)).toHaveLength(2);
  });

  it("学术项目把术语也算作已知概念", () => {
    expect(
      knownNames(facts, [], { kind: "academic", position, upTo: 0 }),
    ).toContain("质库");
  });
});

it("只有标题、注释或引用命令的文件不算有正文", () => {
  expect(hasBody("# 第一章\n\n")).toBe(false);
  expect(hasBody("\\chapter{绪论}\n\\label{ch:1}\n% 待写\n")).toBe(false);
  expect(hasBody("# 第一章\n\n下雨了。")).toBe(true);
});

it("已记下的关系每对只留最近一次，不分方向，驳回的不算", () => {
  const relation = (value: Partial<NovelFact>) =>
    fact({ kind: "relation", object: "沈青萝", relation: "同伴", ...value });
  expect(
    knownRelations([
      relation({}),
      relation({ object: "老秦", relation: "追查" }),
      relation({ subject: "沈青萝", object: "裴照", relation: "怀疑" }),
      relation({ relation: "仇敌", status: "rejected" }),
      fact({}),
    ]),
  ).toEqual(["沈青萝 →怀疑→ 裴照", "裴照 →追查→ 老秦"]);
});
