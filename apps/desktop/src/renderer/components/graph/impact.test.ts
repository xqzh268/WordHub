import {
  graphTimeline,
  type NovelFact,
  projectGraph,
} from "@wordhub/contracts";
import { describe, expect, it } from "vitest";
import { edgeLevel, graphImpact, reach, reviewRequest } from "./impact";

const fact = (
  id: string,
  chapter: string,
  extra: Partial<NovelFact> & Pick<NovelFact, "kind" | "subject">,
): NovelFact => ({
  id,
  statement: "陈述",
  quote: `${id}原文`,
  chapter: `chapters/${chapter}.md`,
  status: "confirmed",
  proposedAt: "2026-12-25T00:00:00.000Z",
  ...extra,
});
const relation = (
  id: string,
  chapter: string,
  subject: string,
  object: string,
) => fact(id, chapter, { kind: "relation", subject, object, relation: "来往" });

const facts = [
  relation("r1", "第二章", "老秦", "裴照"),
  fact("s1", "第五章", { kind: "character_state", subject: "老秦" }),
  relation("r2", "第三章", "裴照", "沈青萝"),
  relation("r3", "第四章", "沈青萝", "沈父"),
  fact("e1", "第七章", {
    kind: "event",
    subject: "改账",
    statement: "老秦挪了几笔利钱",
  }),
  fact("c1", "第六章", {
    kind: "foreshadow",
    subject: "改账",
    statement: "账页缺了一角",
  }),
];
const timeline = graphTimeline(facts);
const graph = projectGraph(facts, timeline);
const node = (id: string) => {
  const found = graph.nodes.find((item) => item.id === id);
  if (!found) throw new Error(id);
  return found;
};

describe("改动会牵动谁", () => {
  it("沿连线分两层，更远的不算", () => {
    const levels = reach(graph.edges, "老秦");
    expect(Object.fromEntries(levels)).toEqual({
      老秦: 0,
      裴照: 1,
      e1: 1,
      沈青萝: 2,
      c1: 2,
    });
    const level = (a: string, b: string) => {
      const edge = graph.edges.find(
        (item) => item.id.includes(a) && item.id.includes(b),
      );
      return edge && edgeLevel(levels, edge);
    };
    expect(level("老秦", "裴照")).toBe(1);
    expect(level("裴照", "沈青萝")).toBe(2);
    expect(level("沈青萝", "沈父")).toBeUndefined();
  });

  it("章节只算直接有关的，按先后列出，每章带原文", () => {
    const impact = graphImpact(graph, node("老秦"), timeline);
    expect(impact.near.map((item) => item.id)).toEqual(["裴照", "e1"]);
    expect(impact.far.map((item) => item.id)).toEqual(["沈青萝", "c1"]);
    expect(
      impact.chapters.map(({ label, facts: list }) => [
        label,
        list.map((item) => item.quote),
      ]),
    ).toEqual([
      ["第二章", ["r1原文"]],
      ["第五章", ["s1原文"]],
      ["第七章", ["e1原文"]],
    ]);
  });

  it("伏笔牵动用到它的事件，连同那一章", () => {
    const impact = graphImpact(graph, node("c1"), timeline);
    expect(impact.chapters.map((item) => item.label)).toEqual([
      "第六章",
      "第七章",
    ]);
  });

  it("请评审核对的话写明改谁、查哪几章", () => {
    const say = (id: string, academic = false) =>
      reviewRequest(node(id), graphImpact(graph, node(id), timeline), academic);
    expect(say("老秦")).toBe(
      "@评审 我打算改动老秦的设定，请核对第二章、第五章、第七章里受影响的地方。",
    );
    expect(say("e1")).toContain("改动“改账”这件事，");
    expect(say("c1")).toContain("改动“改账”这处伏笔，");
    expect(say("老秦", true)).toContain("改动老秦的定义，");
  });
});
