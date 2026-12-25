import type {
  FactGraph,
  FactGraphEdge,
  FactGraphNode,
  NovelFact,
  TimelineEntry,
} from "@wordhub/contracts";
import { chapterText, m, t } from "../../../i18n";
import { joinList } from "../../../i18n/format";
import { prefill } from "../../lib/commands";

/** 改动一个节点会牵动什么：直接相连的一层、再往外的一层，以及要回头核对的章节。 */
export type Impact = {
  near: FactGraphNode[];
  far: FactGraphNode[];
  chapters: Array<{ chapter: string; label: string; facts: NovelFact[] }>;
};

/** 沿连线往外最多两层：节点 → 第几层（自己是 0）。 */
export function reach(
  edges: readonly FactGraphEdge[],
  from: string,
): Map<string, number> {
  const levels = new Map([[from, 0]]);
  for (const level of [1, 2])
    for (const { source, target } of edges)
      for (const [a, b] of [
        [source, target],
        [target, source],
      ] as const)
        if (levels.get(a) === level - 1 && !levels.has(b)) levels.set(b, level);
  return levels;
}

/** 一条连线在第几层；不在牵动范围里时为 undefined。 */
export function edgeLevel(
  levels: ReadonlyMap<string, number>,
  edge: FactGraphEdge,
): number | undefined {
  const a = levels.get(edge.source);
  const b = levels.get(edge.target);
  return a === undefined || b === undefined || a === b
    ? undefined
    : Math.max(a, b);
}

/** 要核对的只算直接有关的：它自己的事实、与它的关系，以及直接相连的事件与伏笔。 */
export function graphImpact(
  graph: FactGraph,
  node: FactGraphNode,
  timeline: readonly TimelineEntry[],
): Impact {
  const levels = reach(graph.edges, node.id);
  const at = (level: number) =>
    graph.nodes.filter((item) => levels.get(item.id) === level);
  const near = at(1);
  const facts = new Set([
    ...node.facts,
    ...graph.edges
      .filter((edge) => edge.source === node.id || edge.target === node.id)
      .flatMap((edge) => edge.history),
    ...near
      .filter((item) => item.kind !== "person")
      .flatMap((item) => item.facts),
  ]);
  return {
    near,
    far: at(2),
    chapters: timeline.flatMap(({ chapter, label }) => {
      const list = [...facts].filter((fact) => fact.chapter === chapter);
      return list.length ? [{ chapter, label, facts: list }] : [];
    }),
  };
}

/** 填进输入框请评审核对的一句话，作者可以再补充怎么改。 */
export function reviewRequest(
  node: FactGraphNode,
  impact: Impact,
  academic: boolean,
): string {
  const { label } = node;
  const chapters = impact.chapters.map((item) => item.label);
  const text = {
    person: academic
      ? m("@评审 我打算改动{label}的定义，请核对{where}里受影响的地方。")
      : m("@评审 我打算改动{label}的设定，请核对{where}里受影响的地方。"),
    event: m("@评审 我打算改动“{label}”这件事，请核对{where}里受影响的地方。"),
    clue: m("@评审 我打算改动“{label}”这处伏笔，请核对{where}里受影响的地方。"),
  }[node.kind];
  return prefill(
    m(text, { label, where: chapters.join("、") }),
    t(text, { label, where: joinList(chapters.map(chapterText)) }),
  );
}
