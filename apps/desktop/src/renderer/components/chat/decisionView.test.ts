import {
  DECISION_TEXT_MAX_CHARS,
  type ProjectDecision,
  type SummaryEntry,
} from "@wordhub/contracts";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { readContextManifest } from "../../state/contextManifest";
import { ContextPanel } from "./ContextPanel";
import {
  decisionDraft,
  decisionsHeadline,
  groupDecisions,
  promotionOf,
  remainingChars,
} from "./decisionView";

const decision = (
  id: string,
  patch: Partial<ProjectDecision> = {},
): ProjectDecision => ({
  id,
  kind: "constraint",
  text: `正文${id}`,
  status: "active",
  createdAt: "2026-12-24T08:00:00.000Z",
  updatedAt: "2026-12-24T08:00:00.000Z",
  ...patch,
});
const entry = (patch: Partial<SummaryEntry> = {}): SummaryEntry => ({
  id: "K1",
  kind: "constraint",
  text: "不用感叹号",
  quote: "不要用感叹号",
  runId: "r1",
  turn: 1,
  status: "active",
  ...patch,
});

describe("项目决定的显示", () => {
  const list = [
    decision("D1", { kind: "decision" }),
    decision("D2", { status: "retired" }),
    decision("D3"),
  ];

  it("有效的按约定、决定排列，空组不列出，已撤回的单独收起", () => {
    const { groups, retired } = groupDecisions(list);
    expect(groups.map((g) => [g.title, g.decisions.map((d) => d.id)])).toEqual([
      ["约定", ["D3"]],
      ["决定", ["D1"]],
    ]);
    expect(retired.map((d) => d.id)).toEqual(["D2"]);
    expect(groupDecisions([list[2]!]).groups).toHaveLength(1);
  });

  it("标题只计有效条目；全部撤回后仍显示，一条都没有时不显示", () => {
    expect(decisionsHeadline(list)).toBe("项目决定 · 2 条");
    expect(decisionsHeadline([list[1]!])).toBe("项目决定 · 0 条");
    expect(decisionsHeadline([])).toBeUndefined();
    expect(decisionsHeadline(undefined)).toBeUndefined();
  });
});

describe("摘要条目与项目决定的对应", () => {
  it("有效的约定与决定可以升级，待办与失效条目不行", () => {
    expect(promotionOf(entry(), [decision("D1")])).toEqual({});
    expect(promotionOf(entry({ kind: "open" }), [])).toBeUndefined();
    expect(promotionOf(entry({ status: "dismissed" }), [])).toBeUndefined();
  });

  it("升级后改过正文的按出处识别，手动记下的按正文识别", () => {
    const source = {
      sessionId: "s1",
      runId: "r1",
      quote: "",
      summaryText: "不用感叹号",
    };
    expect(promotionOf(entry(), [decision("D3", { source })])).toEqual({
      note: "已是项目决定 D3",
    });
    expect(
      promotionOf(entry(), [decision("D4", { text: "不用感叹号" })]),
    ).toEqual({ note: "已是项目决定 D4" });
  });

  it("对应的已撤回时写明；另有有效的一条时以有效的为准", () => {
    const retired = decision("D1", { text: "不用感叹号", status: "retired" });
    expect(promotionOf(entry(), [retired])).toEqual({
      note: "项目决定 D1 已撤回",
    });
    expect(
      promotionOf(entry(), [retired, decision("D2", { text: "不用感叹号" })]),
    ).toEqual({ note: "已是项目决定 D2" });
  });
});

describe("由消息得到默认文字", () => {
  it("去掉开头的 @角色，不认识的名字与句中的 @ 保留", () => {
    expect(decisionDraft("@写手 每章五千字 ")).toEqual({
      text: "每章五千字",
      truncated: false,
    });
    expect(decisionDraft("@路人 每章五千字").text).toBe("@路人 每章五千字");
    expect(decisionDraft("请 @写手 续写").text).toBe("请 @写手 续写");
  });

  it("超过上限时截到上限并标明，不切断一个字", () => {
    const exact = "长".repeat(DECISION_TEXT_MAX_CHARS);
    expect(decisionDraft(`@写手 ${exact}`)).toEqual({
      text: exact,
      truncated: false,
    });
    expect(decisionDraft(`${exact}尾`)).toEqual({
      text: exact,
      truncated: true,
    });
    const head = exact.slice(1);
    expect(decisionDraft(`${head}𠮷`)).toEqual({ text: head, truncated: true });
  });

  it("剩余字数不计首尾空白，超出为负", () => {
    expect(remainingChars(" 四个字符 \n")).toBe(DECISION_TEXT_MAX_CHARS - 4);
    expect(remainingChars("长".repeat(DECISION_TEXT_MAX_CHARS + 2))).toBe(-2);
  });
});

describe("上下文清单里的项目决定", () => {
  const render = (patch: Record<string, unknown> = {}) =>
    renderToStaticMarkup(
      createElement(ContextPanel, {
        entries: readContextManifest([
          {
            id: "project-decisions",
            kind: "memory",
            estimatedTokens: 300,
            entries: 8,
            ...patch,
          },
        ])!,
      }),
    ).replace(/<[^>]+>/g, "");

  it("显示名称与带入条数，标题注明含项目决定", () => {
    const text = render();
    expect(text).toContain("含项目决定");
    expect(text).toContain("带入 8 条");
    expect(text).not.toContain("未带入");
  });

  it("有省略时写明条数，不重复计为已裁剪", () => {
    const text = render({ omittedEntries: 3, truncated: true });
    expect(text).toContain("3 条未带入");
    expect(text).not.toContain("已裁剪");
  });
});
