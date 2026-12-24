import { describe, expect, it } from "vitest";
import {
  locateQuote,
  mergeOperations,
  parseOperations,
  type SummaryContent,
} from "./merge.js";
import { finishRebuild } from "./state.js";
import { entry } from "./test-events.js";
import type { SessionTurn } from "./turns.js";

const turn = (
  number: number,
  user: string,
  assistant = "好的。",
): SessionTurn => ({
  turn: number,
  runId: `run_${number}`,
  kind: "chat",
  user,
  assistant,
  seq: number * 10,
});
const content = (
  entries: SummaryContent["entries"] = [],
  progress = "",
): SummaryContent => ({ coveredTurns: 0, throughSeq: 0, entries, progress });
const add = (extra: Record<string, unknown> = {}) => ({
  kind: "constraint",
  text: "不用感叹号",
  quote: "以后不要用感叹号",
  turn: 1,
  ...extra,
});
const merge = (
  current: SummaryContent,
  output: Record<string, unknown>,
  turns: SessionTurn[],
  next = 10,
) =>
  mergeOperations(
    current,
    parseOperations(JSON.stringify(output))!,
    turns,
    next,
  );
const USER = "写第一章。以后不要用感叹号。";

describe("解析整理结果", () => {
  it("容忍代码围栏、前后说明与说明里的括号", () => {
    for (const text of [
      '```json\n{"add":[],"close":["K1"]}\n```',
      '按 {kind} 整理如下：\n{"add":[],"close":["K1"]}\n以上 {完}。',
    ])
      expect(parseOperations(text)).toEqual({ add: [], close: ["K1"] });
    expect(parseOperations('{"progress":"写到 } 与 \\" 处"}')?.progress).toBe(
      '写到 } 与 " 处',
    );
  });

  it("不是合法 JSON 或没有可用字段时视为失败", () => {
    for (const text of ["", "无法整理", '{"add":[', "{}", '{"add":"x"}', "[]"])
      expect(parseOperations(text)).toBeUndefined();
  });

  it("逐个校验字段，不合格的条目丢弃，过长的截断", () => {
    const parsed = parseOperations(
      JSON.stringify({
        add: [
          add({ kind: "rule" }),
          add({ text: " " }),
          add({ quote: 3 }),
          null,
          add({ text: "长".repeat(400), turn: "1", replaces: "K2" }),
        ],
        close: [1, "K3"],
        progress: "进".repeat(700),
      }),
    )!;
    expect(parsed.add).toHaveLength(1);
    expect(parsed.add[0]).toMatchObject({ turn: 1, replaces: ["K2"] });
    expect(parsed.add[0]!.text).toHaveLength(300);
    expect(parsed.close).toEqual(["K3"]);
    expect(parsed.progress).toHaveLength(600);
  });
});

describe("核对原话", () => {
  it("忽略换行与连续空白的差异和首尾引号，返回原文写法", () => {
    expect(locateQuote("用  三线表\r\n不要竖线", "“三线表 不要竖线”")).toBe(
      "三线表\n不要竖线",
    );
    expect(locateQuote("公式写成 a+b (1.5)?", "a+b (1.5)?")).toBe("a+b (1.5)?");
  });

  it("短句只在自成一句时才算", () => {
    expect(locateQuote("可以，就这样", "可以")).toBe("可以");
    expect(locateQuote("同意。", "“同意。”")).toBe("同意");
    expect(locateQuote("这样可以吗", "可以")).toBeUndefined();
    expect(locateQuote("可以，就这样", "，")).toBeUndefined();
  });

  it("对不上的不算", () => {
    expect(locateQuote("以后不要用感叹号", "以后不用感叹号")).toBeUndefined();
  });

  it("超长原话对得上时保留前 300 字", () => {
    const long = "甲乙丙丁".repeat(100);
    expect(locateQuote(long, long)).toHaveLength(300);
  });
});

describe("合并", () => {
  it("新增条目编号递增并记录出处，推进覆盖范围", () => {
    const result = merge(content(), { add: [add()], progress: "写到第一章" }, [
      turn(1, USER),
      turn(2, "继续"),
    ]);
    expect(result.content).toEqual({
      coveredTurns: 2,
      throughSeq: 20,
      progress: "写到第一章",
      entries: [
        {
          id: "K10",
          kind: "constraint",
          text: "不用感叹号",
          quote: "以后不要用感叹号",
          runId: "run_1",
          turn: 1,
          status: "active",
        },
      ],
    });
    expect(result.nextNumber).toBe(11);
  });

  it("只出现在助手答复里的原话不收，也不收本次范围以外的轮次", () => {
    const result = merge(
      content(),
      { add: [add({ quote: "建议养一只黑猫" })] },
      [turn(1, "看看还缺什么", "建议养一只黑猫。")],
    );
    expect(result.content.entries).toEqual([]);
    expect(
      merge(content(), { add: [add()] }, [turn(2, "继续写")]).content.entries,
    ).toEqual([]);
  });

  it("轮号写错但只在一轮里找到时更正；多轮都有时丢弃", () => {
    const output = { add: [add({ turn: 9 })] };
    expect(
      merge(content(), output, [turn(1, "继续"), turn(2, USER)]).content
        .entries[0],
    ).toMatchObject({ turn: 2, runId: "run_2" });
    expect(
      merge(content(), output, [turn(1, USER), turn(2, USER)]).content.entries,
    ).toEqual([]);
  });

  it("与有效条目文本相同的不重复添加，但数字不同的算两条", () => {
    const current = content([entry("K1", "图宽 1.5 厘米。")]);
    const texts = (text: string) =>
      merge(current, { add: [add({ text })] }, [turn(1, USER)]).content.entries
        .length;
    expect(texts("图宽1.5厘米")).toBe(1);
    expect(texts("图宽15厘米")).toBe(2);
  });

  it("只能替换有效条目，未知编号忽略，被替换的保留在记录里", () => {
    const current = content([
      entry("K1", "每章三千字"),
      entry("K2", "旧决定", { status: "closed", kind: "open" }),
      entry("K3", "作废过", { status: "dismissed", quote: "别的话" }),
    ]);
    const { entries } = merge(
      current,
      { add: [add({ replaces: ["K1", "K2", "K3", "K10", "K99"] })] },
      [turn(1, USER)],
    ).content;
    expect(entries.map((item) => [item.id, item.status])).toEqual([
      ["K1", "replaced"],
      ["K2", "closed"],
      ["K3", "dismissed"],
      ["K10", "active"],
    ]);
    expect(entries[0]!.replacedBy).toBe("K10");
    expect(current.entries[0]!.status).toBe("active");
  });

  it("只能了结待办", () => {
    const { entries } = merge(
      content([
        entry("K1", "约定"),
        entry("K2", "姓氏未定", { kind: "open" }),
        entry("K3", "已替换", { kind: "open", status: "replaced" }),
      ]),
      { close: ["K1", "K2", "K3", "K7"] },
      [turn(1, USER)],
    ).content;
    expect(entries.map((item) => item.status)).toEqual([
      "active",
      "closed",
      "replaced",
    ]);
  });

  it("作废的内容不会重新登记，也不会因此替换别的条目", () => {
    const current = content([
      entry("K1", "不用感叹号", { status: "dismissed", quote: "别的原话" }),
      entry("K2", "换个说法", {
        status: "dismissed",
        quote: "写第一章。以后",
      }),
      entry("K3", "保持不变"),
    ]);
    const { entries } = merge(
      current,
      {
        add: [
          add({ replaces: ["K3"] }),
          add({ text: "全新文本", quote: "写第一章。以后" }),
        ],
      },
      [turn(1, USER)],
    ).content;
    expect(entries).toEqual(current.entries);
  });

  it("缺少进展时保留旧的", () => {
    expect(
      merge(content([], "旧进展"), { add: [], progress: " " }, [turn(1, USER)])
        .content.progress,
    ).toBe("旧进展");
  });
});

describe("重建结果替换旧摘要", () => {
  it("保留作废条目，挡住期间新作废的内容，期间恢复的照常有效", () => {
    const current = content([
      entry("K1", "开始前作废", { status: "dismissed" }),
      entry("K2", "期间恢复"),
      entry("K3", "期间作废", { status: "dismissed" }),
      entry("K4", "旧的有效条目"),
    ]);
    const rebuilt = content([
      entry("K1", "开始前作废", { status: "dismissed" }),
      entry("K2", "期间恢复", { status: "dismissed" }),
      entry("K5", "期间作废"),
      entry("K6", "重新登记", { quote: "另一句原话" }),
    ]);
    expect(
      finishRebuild(rebuilt, current, new Set(["K1", "K2"])).entries.map(
        (item) => [item.id, item.status],
      ),
    ).toEqual([
      ["K1", "dismissed"],
      ["K2", "active"],
      ["K3", "dismissed"],
      ["K6", "active"],
    ]);
  });
});
