import { describe, expect, it } from "vitest";
import {
  challengeThreads,
  compareLedger,
  CONCLUSION_MAX_CHARS,
  EXCERPT_MAX_CHARS,
  idsInText,
  ledgerIds,
} from "./ledger.js";

const LEDGER = [
  "# 论断与证据台账",
  "| 编号 | 论断 |",
  "|---|---|",
  "| C-001 | 示例 |",
  "| C-27 | 与 C-90 有关 |",
].join("\n");
const compare = (source: string, ledger = LEDGER) =>
  compareLedger({ source, ledger, threads: [] });

describe("编号识别", () => {
  it("不误伤编码、标准号和其他连字符文字", () => {
    expect(
      idsInText(
        "UTF-8、UTF-16、GB-2312、WS-01、SHA-256、C-5、C-28-a、xC-28、C-28.5、2024-C-28",
      ),
    ).toEqual([]);
    expect(idsInText("依据C-28，D-12；(P-03)、L-01。")).toEqual([
      "C-28",
      "D-12",
      "P-03",
      "L-01",
    ]);
  });

  it("展开区间，字母不同或倒序时按单个编号处理", () => {
    expect(idsInText("C-28 至 C-31")).toEqual(["C-28", "C-29", "C-30", "C-31"]);
    expect(idsInText("C-08--C-10、P-01")).toEqual([
      "C-08",
      "C-09",
      "C-10",
      "P-01",
    ]);
    expect(idsInText("C-28 至 D-12")).toEqual(["C-28", "D-12"]);
    expect(idsInText("C-31--C-28")).toEqual(["C-31", "C-28"]);
  });

  it("台账只认单独成格或条目开头的编号", () => {
    expect([...ledgerIds(LEDGER)]).toEqual(["C-001", "C-27"]);
    expect([...ledgerIds("## C-01 标题\n- **D-02**：说明 C-77")]).toEqual([
      "C-01",
      "D-02",
    ]);
    expect([...ledgerIds("已登记 C-01 和 C-02")]).toEqual(["C-01", "C-02"]);
  });
});

describe("章节与台账对比", () => {
  it("没有差异时返回空", () => {
    expect(compare("正文。% 依据 C-27")).toBeUndefined();
    expect(
      compare("采用 UTF-8 编码，T-34 与 H-264 只是型号。"),
    ).toBeUndefined();
  });

  it("注释里的编号附所属那句正文，注释独占一行时取上一行", () => {
    expect(
      compare(
        "第一句。调度器只读状态。% 依据 C-28 至 C-29\n% 另见 D-12\n比例为 50\\% 的 C-30 论断。",
      )?.missing,
    ).toEqual([
      {
        id: "C-28",
        line: 1,
        excerpt: "调度器只读状态。",
        comment: "依据 C-28 至 C-29",
      },
      {
        id: "C-29",
        line: 1,
        excerpt: "调度器只读状态。",
        comment: "依据 C-28 至 C-29",
      },
      {
        id: "D-12",
        line: 2,
        excerpt: "调度器只读状态。",
        comment: "另见 D-12",
      },
      { id: "C-30", line: 3, excerpt: "比例为 50\\% 的 C-30 论断。" },
    ]);
  });

  it("标签和路径里的字样不算，节选限长", () => {
    expect(
      compare("\\label{C-40}\\ref{C-41}\\includegraphics[width=1cm]{C-42}"),
    ).toBeUndefined();
    const excerpt = compare(`${"长".repeat(400)}C-28`)?.missing[0]?.excerpt;
    expect(excerpt).toHaveLength(EXCERPT_MAX_CHARS);
  });

  it("列出“待登记”，带编号的由编号判断", () => {
    const diff = compare(
      "写入前校验哈希。% 待登记：store.ts:12\n已有论断。% C-27 待登记\n新论断。% C-28，待登记",
    );
    expect(diff?.unregistered.map(({ line }) => line)).toEqual([1, 3]);
    expect(diff?.missing.map(({ id }) => id)).toEqual(["C-28"]);
  });
});

describe("质询线程", () => {
  const event = (seq: number, type: string, payload: object) => ({
    seq,
    type,
    payload: { threadId: "t1", ...payload },
  });
  const raise = event(1, "challenge.raise", {
    claim: "端口写错",
    target: "writer",
    citations: [{ source: "chapters/4-design.tex", quote: "x" }],
  });
  const resolvedOf = (events: Parameters<typeof challengeThreads>[0]) =>
    compareLedger({
      source: "",
      ledger: LEDGER,
      threads: challengeThreads(events, "chapters/4-design.tex"),
    })?.resolved ?? [];

  it("只取被接受或部分接受的，附限长结论", () => {
    const reply = (disposition: string, text = "已改为 8080") =>
      event(2, "challenge.reply", { disposition, text });
    expect(resolvedOf([raise, reply("accept")])).toEqual([
      {
        threadId: "t1",
        claim: "端口写错",
        disposition: "accept",
        conclusion: "已改为 8080",
        seq: 2,
      },
    ]);
    expect(resolvedOf([raise, reply("partial")])).toHaveLength(1);
    expect(resolvedOf([raise, reply("refute")])).toEqual([]);
    expect(resolvedOf([raise])).toEqual([]);
    expect(
      resolvedOf([raise, reply("accept", "长".repeat(2000))])[0]?.conclusion,
    ).toHaveLength(CONCLUSION_MAX_CHARS);
  });

  it("重新质询后不算了结，用户裁决接受修改算了结", () => {
    const accept = event(2, "challenge.reply", {
      disposition: "accept",
      text: "改了",
    });
    const again = { ...raise, seq: 3 };
    expect(resolvedOf([raise, accept, again])).toEqual([]);
    const decide = (decision: string) =>
      event(4, "escalation.resolved", { decision });
    expect(resolvedOf([raise, decide("accept")])).toHaveLength(1);
    expect(resolvedOf([raise, decide("keep")])).toEqual([]);
  });

  it("与章节无关的线程不取", () => {
    expect(
      challengeThreads(
        [event(1, "challenge.raise", { claim: "x", target: "writer" })],
        "chapters/4-design.tex",
      ),
    ).toEqual([]);
  });
});
