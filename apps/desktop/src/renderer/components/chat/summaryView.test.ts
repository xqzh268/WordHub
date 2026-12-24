import type { SummaryEntry } from "@wordhub/contracts";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { readContextManifest } from "../../state/contextManifest";
import { ContextPanel } from "./ContextPanel";
import {
  groupEntries,
  inactiveNote,
  summaryHeadline,
  summaryMeta,
} from "./summaryView";

const entry = (
  id: string,
  patch: Partial<SummaryEntry> = {},
): SummaryEntry => ({
  id,
  kind: "constraint",
  text: `正文${id}`,
  quote: "原话",
  runId: "r1",
  turn: 1,
  status: "active",
  ...patch,
});
const summary = (entries: SummaryEntry[]) => ({
  coveredTurns: 12,
  throughSeq: 90,
  totalTurns: 14,
  entries,
  progress: "",
  updatedAt: "2026-12-24T08:00:00.000Z",
});

describe("会话摘要的显示", () => {
  const entries = [
    entry("K1", { kind: "open" }),
    entry("K2", { status: "replaced", replacedBy: "K4" }),
    entry("K3", { status: "dismissed" }),
    entry("K4"),
    entry("K5", { kind: "open", status: "closed" }),
  ];

  it("有效条目按约定、决定、待办排列，空组不列出，其余单独收起", () => {
    const { groups, inactive } = groupEntries(entries);
    expect(groups.map((g) => [g.title, g.entries.map((e) => e.id)])).toEqual([
      ["约定", ["K4"]],
      ["待办", ["K1"]],
    ]);
    expect(inactive.map((e) => e.id)).toEqual(["K2", "K3", "K5"]);
  });

  it("标题只计有效条目", () => {
    expect(
      summaryHeadline({
        enabled: true,
        updating: true,
        summary: summary(entries),
      }),
    ).toEqual({
      text: "会话摘要 · 已整理 12 轮 · 2 条",
      updating: true,
      failed: false,
    });
  });

  it("没有摘要时，只有正在整理或失败才显示", () => {
    expect(summaryHeadline(undefined)).toBeUndefined();
    expect(summaryHeadline({ enabled: true, updating: false })).toBeUndefined();
    expect(summaryHeadline({ enabled: true, updating: true })).toMatchObject({
      text: "会话摘要",
      updating: true,
    });
    expect(
      summaryHeadline({ enabled: true, updating: false, error: "超时" }),
    ).toMatchObject({ text: "会话摘要", failed: true });
  });

  it("失效条目写明状态，被替换的写明替换它的条目", () => {
    expect(entries.map((item) => inactiveNote(item, entries))).toEqual([
      undefined,
      "已替换为：正文K4",
      "已作废，不再带给后面的角色",
      undefined,
      "已了结",
    ]);
    expect(
      inactiveNote(entry("K6", { status: "replaced", replacedBy: "K9" }), []),
    ).toBe("已替换为：K9");
  });

  it("费用未知、时间无效时不显示对应项", () => {
    expect(summaryMeta({ ...summary([]), updatedAt: "" })).toEqual([]);
    expect(
      summaryMeta({ ...summary([]), model: "m", costUsd: 0.0012 }),
    ).toEqual([
      "模型 m",
      "累计费用 $0.001200",
      expect.stringMatching(/^更新于 /),
    ]);
  });
});

describe("上下文清单里的会话摘要", () => {
  const render = (patch: Record<string, unknown> = {}) =>
    renderToStaticMarkup(
      createElement(ContextPanel, {
        entries: readContextManifest([
          {
            id: "session-summary",
            kind: "memory",
            estimatedTokens: 800,
            coveredTurns: 20,
            entries: 9,
            ...patch,
          },
        ])!,
      }),
    ).replace(/<[^>]+>/g, "");

  it("显示整理轮数与带入条数，标题注明含会话摘要", () => {
    const text = render();
    expect(text).toContain("含会话摘要");
    expect(text).toContain("整理了 20 轮 · 带入 9 条");
    expect(text).not.toContain("未带入");
  });

  it("有省略时写明条数，不再重复计为已裁剪", () => {
    const text = render({ omittedEntries: 3, truncated: true });
    expect(text).toContain("3 条未带入");
    expect(text).not.toContain("已裁剪");
  });

  it("不合法的数字被丢弃", () => {
    expect(
      readContextManifest([
        {
          id: "session-summary",
          kind: "memory",
          coveredTurns: -1,
          entries: "9",
          omittedEntries: 1.5,
        },
      ])?.[0],
    ).toMatchObject({
      coveredTurns: undefined,
      entries: undefined,
      omittedEntries: undefined,
    });
  });
});
