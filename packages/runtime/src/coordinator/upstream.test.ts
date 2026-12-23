import { describe, expect, it } from "vitest";
import {
  describeThreads,
  describeUpstream,
  REPORT_MAX_CHARS,
  REPORTS_TOTAL_MAX_CHARS,
  THREADS_MAX_CHARS,
} from "./upstream.js";

const finished = (seq: number, text: string) => ({
  seq,
  type: "run.finished",
  payload: { ok: true, model: "m", usage: { input: 1 }, text },
});
const updated = (seq: number, payload: Record<string, unknown>) => ({
  seq,
  type: "file.updated",
  payload,
});

describe("上游产物引用", () => {
  it("同一文件只留最后一次写入，且不含正文", () => {
    const result = describeUpstream([
      updated(1, { path: "chapters/一.md", revisionId: "r1", content: "旧稿" }),
      updated(2, {
        projectId: "p",
        path: "chapters/a.tex",
        revisionId: "r2",
        content: "正文",
        format: "latex",
      }),
      updated(3, {
        path: "chapters/一.md",
        revisionId: "r3",
        content: "新稿 𠮷字\n第二段",
      }),
    ]);
    expect(JSON.parse(JSON.stringify(result))).toEqual({
      files: [
        {
          path: "chapters/a.tex",
          revisionId: "r2",
          format: "latex",
          chars: 2,
        },
        { path: "chapters/一.md", revisionId: "r3", chars: 7 },
      ],
      reports: [],
    });
  });

  it("短总结原样保留，丢弃用量等无关字段", () => {
    expect(describeUpstream([finished(4, "完成。")]).reports).toEqual([
      { seq: 4, ok: true, text: "完成。" },
    ]);
  });

  it("单条总结超限时保留首尾并注明省略字数和查询方式", () => {
    const text = `开头${"中".repeat(9996)}结尾`;
    const [report] = describeUpstream([finished(7, text)]).reports;
    expect(report!.text.length).toBeLessThanOrEqual(REPORT_MAX_CHARS);
    expect(report!.text).toMatch(/^开头[\s\S]*结尾$/u);
    const marker = /\n（中间省略约 (\d+) 字）\n/u.exec(report!.text)!;
    expect(report!.text.length - marker[0].length + Number(marker[1])).toBe(
      text.length,
    );
    expect(report!.note).toContain("seq=7");
    expect(report!.note).toContain("history.search");
  });

  it("恰好等于单条上限时不截断", () => {
    const text = "字".repeat(REPORT_MAX_CHARS);
    expect(describeUpstream([finished(1, text)]).reports[0]).toEqual({
      seq: 1,
      ok: true,
      text,
    });
  });

  it("多条总结合计不超限，短的完整保留", () => {
    const { reports } = describeUpstream([
      finished(1, "甲".repeat(7000)),
      finished(2, "短总结"),
      finished(3, "乙".repeat(7000)),
    ]);
    expect(
      reports.reduce((sum, report) => sum + report.text.length, 0),
    ).toBeLessThanOrEqual(REPORTS_TOTAL_MAX_CHARS);
    expect(reports.map((report) => report.seq)).toEqual([1, 2, 3]);
    expect(reports[1]!.text).toBe("短总结");
    expect(reports[0]!.text.length).toBeGreaterThan(3900);
    expect(reports[2]!.text.length).toBeGreaterThan(3900);
  });
});

describe("质询线程", () => {
  const event = (type: string, payload: Record<string, unknown>) => ({
    type,
    actor: { id: "reviewer" },
    payload,
  });
  const long = "矛".repeat(7000);

  it("未超限时原样保留全部明细", () => {
    expect(
      describeThreads([
        event("challenge.raise", { threadId: "a", claim: "冲突" }),
        event("challenge.resolved", { threadId: "a", resolution: "accepted" }),
      ]),
    ).toEqual([
      {
        type: "challenge.raise",
        agent: "reviewer",
        threadId: "a",
        claim: "冲突",
      },
      {
        type: "challenge.resolved",
        agent: "reviewer",
        threadId: "a",
        resolution: "accepted",
      },
    ]);
  });

  it("超限时已解决线程只留结论，未解决线程完整保留", () => {
    const open = { threadId: "open", claim: long };
    expect(
      describeThreads([
        event("challenge.raise", { threadId: "a", claim: long }),
        event("challenge.raise", open),
        event("challenge.reply", { threadId: "a", text: "接受" }),
        event("escalation.created", { threadId: "b", reason: "两轮未决" }),
        event("escalation.resolved", { threadId: "b", decision: "keep" }),
        event("challenge.resolved", { threadId: "b", resolution: "kept" }),
        event("challenge.resolved", { threadId: "a", resolution: "accepted" }),
      ]),
    ).toEqual([
      { threadId: "a", status: "resolved", resolution: "accepted" },
      { type: "challenge.raise", agent: "reviewer", ...open },
      {
        threadId: "b",
        status: "resolved",
        decision: "keep",
        resolution: "kept",
      },
    ]);
  });

  it("返工节点保留经用户裁决的线程明细", () => {
    const events = [
      event("challenge.raise", { threadId: "a", claim: long }),
      event("challenge.resolved", { threadId: "a", resolution: "accepted" }),
      event("challenge.raise", { threadId: "b", claim: long }),
      event("escalation.resolved", { threadId: "b", decision: "accept" }),
    ];
    const result = describeThreads(events, { keepAdjudicated: true });
    expect(result).toHaveLength(3);
    expect(result[1]).toMatchObject({ threadId: "b", claim: long });
    expect(describeThreads(events)).toHaveLength(2);
  });

  it("未解决线程自身超限也不截断，重新质询的线程视为未解决", () => {
    const events = [
      event("challenge.raise", { threadId: "a", claim: long }),
      event("challenge.resolved", { threadId: "a", resolution: "accepted" }),
      event("challenge.raise", { threadId: "a", claim: long, round: 2 }),
    ];
    const result = describeThreads(events);
    expect(result).toHaveLength(3);
    expect(JSON.stringify(result).length).toBeGreaterThan(THREADS_MAX_CHARS);
    expect(result[2]).toMatchObject({ claim: long, round: 2 });
  });
});
