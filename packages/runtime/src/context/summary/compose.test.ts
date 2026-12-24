import { describe, expect, it } from "vitest";
import { estimateTokens } from "../builder.js";
import { composeSummary, SESSION_SUMMARY_HEADER } from "./compose.js";
import type { SummaryContent } from "./merge.js";
import {
  buildSummaryRequest,
  SUMMARY_INPUT_TOKENS,
  SUMMARY_SYSTEM_PROMPT,
} from "./prompt.js";
import { entry } from "./test-events.js";
import type { SessionTurn } from "./turns.js";

const content: SummaryContent = {
  coveredTurns: 5,
  throughSeq: 50,
  progress: `进展标记${"进".repeat(100)}`,
  entries: [
    entry("K1", `旧约定${"甲".repeat(60)}`, { quote: "原话一" }),
    entry("K2", `旧决定${"乙".repeat(60)}`, { kind: "decision", turn: 2 }),
    entry("K3", `旧待办${"丙".repeat(60)}`, { kind: "open", turn: 3 }),
    entry("K4", `新约定${"丁".repeat(60)}`, { turn: 4 }),
    entry("K5", `新决定${"戊".repeat(60)}`, { kind: "decision", turn: 5 }),
    entry("K6", "已作废内容", { status: "dismissed" }),
    entry("K7", "被替换内容", { status: "replaced" }),
  ],
};

describe("摘要文本", () => {
  it("预算充足时带入全部有效条目、原话与进展，不含失效条目", () => {
    const full = composeSummary(content, 2000);
    expect(full).toMatchObject({
      entries: 5,
      omittedEntries: 0,
      truncated: false,
    });
    expect(full.text).toContain("至今没有撤销");
    expect(full.text).toContain("以本轮为准");
    expect(full.text).toContain("不代表写入授权");
    expect(full.text).toContain("作者原话：“原话一”");
    expect(full.text).toContain("进展（仅供参考）：进展标记");
    expect(full.text).not.toContain("已作废内容");
    expect(full.text).not.toContain("被替换内容");
  });

  it("逐级省去：原话、进展、较旧的决定与待办、最后才是较旧的约定", () => {
    // 从宽到窄收紧预算，记录每一级还剩什么。
    const stages: string[] = [];
    for (let budget = 1000; budget >= 0; budget -= 1) {
      const { text, entries, omittedEntries, estimatedTokens } = composeSummary(
        content,
        budget,
      );
      expect(estimatedTokens).toBeLessThanOrEqual(budget);
      expect(entries + omittedEntries).toBe(5);
      if (text && omittedEntries)
        expect(text).toContain(`另有 ${omittedEntries} 条`);
      const stage = [
        text.includes("作者原话") && "原话",
        text.includes("进展标记") && "进展",
        ...["旧约定", "旧决定", "旧待办", "新约定", "新决定"].map(
          (label) => text.includes(label) && label,
        ),
      ]
        .filter(Boolean)
        .join(" ");
      if (stages.at(-1) !== stage) stages.push(stage);
    }
    expect(stages).toEqual([
      "原话 进展 旧约定 旧决定 旧待办 新约定 新决定",
      "进展 旧约定 旧决定 旧待办 新约定 新决定",
      "旧约定 旧决定 旧待办 新约定 新决定",
      "旧约定 旧待办 新约定 新决定",
      "旧约定 新约定 新决定",
      "旧约定 新约定",
      "新约定",
      "",
    ]);
  });

  it("没有有效条目也没有进展时为空", () => {
    expect(
      composeSummary({ ...content, entries: [], progress: "" }, 2000),
    ).toMatchObject({ text: "", truncated: false });
    expect(
      composeSummary({ ...content, entries: [] }, 2000).text.startsWith(
        SESSION_SUMMARY_HEADER,
      ),
    ).toBe(true);
  });
});

describe("分批请求", () => {
  const empty = { coveredTurns: 0, throughSeq: 0, entries: [], progress: "" };
  const turn = (
    number: number,
    user: string,
    assistant: string,
  ): SessionTurn => ({
    turn: number,
    runId: `run_${number}`,
    kind: "chat",
    user,
    assistant,
    seq: number,
  });
  const size = (prompt: string) =>
    estimateTokens(SUMMARY_SYSTEM_PROMPT) + estimateTokens(prompt);

  it("放不下就分批，每批都在上限内，按顺序覆盖全部轮次", () => {
    let rest = Array.from({ length: 12 }, (_, index) =>
      turn(index + 1, `问${index + 1}${"问".repeat(3000)}`, "答".repeat(9000)),
    );
    const seen: number[] = [];
    let batches = 0;
    while (rest.length) {
      const request = buildSummaryRequest(empty, rest);
      expect(size(request.prompt)).toBeLessThanOrEqual(SUMMARY_INPUT_TOKENS);
      seen.push(...request.turns.map((item) => item.turn));
      rest = rest.slice(request.turns.length);
      batches += 1;
    }
    expect(batches).toBeGreaterThan(1);
    expect(seen).toEqual(Array.from({ length: 12 }, (_, index) => index + 1));
  });

  it("单轮过长时作者输入保留全文，答复节选头尾", () => {
    const user = `开头${"问".repeat(15_000)}结尾`;
    const { prompt } = buildSummaryRequest(empty, [
      turn(1, user, `答首${"答".repeat(20_000)}答尾`),
    ]);
    expect(prompt).toContain(user);
    expect(prompt).toContain("答首");
    expect(prompt).toContain("答尾");
    expect(size(prompt)).toBeLessThanOrEqual(SUMMARY_INPUT_TOKENS);
    const huge = buildSummaryRequest(empty, [
      turn(1, `开头${"问".repeat(60_000)}结尾`, "好"),
    ]).prompt;
    expect(huge).toContain("开头");
    expect(huge).toContain("结尾\n【助手答复】");
    expect(size(huge)).toBeLessThanOrEqual(SUMMARY_INPUT_TOKENS);
  });

  it("列出有效与已作废的条目，不列已替换的", () => {
    const { prompt } = buildSummaryRequest(content, [turn(6, "继续", "好")]);
    expect(prompt).toContain("K1 [约定] 旧约定");
    expect(prompt).toContain("不要再登记】\n- 已作废内容");
    expect(prompt).not.toContain("被替换内容");
  });
});
