import { chapterBasenameWithoutExtension, chapterNumberFromName, compareChapters } from "@wordhub/novel";
import { type AliasLink, resolveName } from "./aliases.js";
import type { ChapterSummary, NovelFact } from "./facts.js";

/**
 * 关系图谱是事实的**投影**，不是另一份可手改的数据：
 * 人物来自人物状态与关系事实里出现的名字，人物之间的边来自关系事实；
 * 关键事件与伏笔各自成为节点，文字里提到谁就连到谁。
 * 出现时刻（revealed_at）就是事实所在章节在时间轴上的位置。
 * 只有“已确认”的事实算数；待确认的只在用户打开开关时以虚线淡色显示；已驳回的永远不进图。
 */

export type TimelineEntry = {
  chapter: string;
  /** 章节显示名（去掉目录与扩展名） */
  label: string;
  /** 0 起的位置 */
  index: number;
};

/** 边的类别：两端都是人物为 person；含伏笔为 clue；其余为 event。 */
export type GraphKind = "person" | "event" | "clue";

export type FactGraphNode = {
  /** 人物是名字；事件与伏笔是事实 id */
  id: string;
  kind: GraphKind;
  label: string;
  /** 第一次出现的章节位置 */
  firstIndex: number;
  /** 所有支撑它的事实都还没确认 */
  pending: boolean;
  /** 截至当前时刻最近的一条人物状态 */
  state?: NovelFact;
  /**
   * 人物：截至当前时刻他的状态与关系，按章节先后（人名已按别名合并），不含提到他的事件与伏笔。
   * 事件与伏笔：它自己那一条。
   */
  facts: NovelFact[];
  /** 截至当前时刻已并入它的别名（揭晓章节在所选章节之前或没有指明） */
  aliases: Array<{ name: string; linkId: string; chapter?: string }>;
};

export type FactGraphEdge = {
  id: string;
  kind: GraphKind;
  source: string;
  target: string;
  /** 关系名；事件与伏笔的连线没有名字，为空 */
  label: string;
  /** 这条关系（当前形态）出现的章节位置 */
  index: number;
  pending: boolean;
  fact: NovelFact;
  /** 人物：这一对之前的关系变化，按章节先后（含当前这条）；事件与伏笔：依据的那一条 */
  history: NovelFact[];
};

export type FactGraph = {
  nodes: FactGraphNode[];
  edges: FactGraphEdge[];
};

/** 时间轴：所有出现过（未被驳回）事实或摘要的章节，按章号再按名称排好。 */
export function graphTimeline(
  facts: readonly NovelFact[],
  summaries: readonly ChapterSummary[] = [],
): TimelineEntry[] {
  const chapters = new Set<string>();
  for (const fact of facts) if (fact.status !== "rejected") chapters.add(fact.chapter);
  for (const summary of summaries) chapters.add(summary.chapter);
  return [...chapters]
    .map((chapter) => ({
      chapter,
      name: chapterBasenameWithoutExtension(chapter),
      number: chapterNumberFromName(chapter),
    }))
    .sort(compareChapters)
    .map((item, index) => ({
      chapter: item.chapter,
      label: item.name,
      index,
    }));
}

export type ProjectOptions = {
  /** 显示到第几章（0 起、含该章）；默认到最后一章 */
  upToIndex?: number;
  /** 把待确认的也画出来（虚线淡色）；默认不画 */
  includeProposed?: boolean;
  /** 别名合并：到所选章节为止已揭晓的别名并入规范名 */
  aliases?: readonly AliasLink[];
};

/**
 * 按别名把事实里的人名换成规范名（返回副本，原事实不动）。
 * 同一个名字在不同章节可能指不同的人，所以按“到第 upTo 章为止”判断。
 */
export function resolveFactNames(
  facts: readonly NovelFact[],
  position: ReadonlyMap<string, number>,
  upTo: number,
  aliases: readonly AliasLink[] = [],
): NovelFact[] {
  if (aliases.length === 0) return [...facts];
  return facts.map((fact) => {
    const subject = resolveName(fact.subject, aliases, position, upTo);
    const object = fact.object
      ? resolveName(fact.object, aliases, position, upTo)
      : undefined;
    if (subject === fact.subject && object === fact.object) return fact;
    return { ...fact, subject, ...(object ? { object } : {}) };
  });
}

/** 名字太短时（如“甲”）在句子里碰巧出现的可能太大，不据此连线。 */
const MIN_NAME = 2;
/** 节点上最多显示几个字。 */
const MAX_LABEL = 10;

/**
 * 文字里提到了哪些名字。长名优先，匹配过的字不再参与：
 * 名单里有“老秦家的”时，写到“老秦家的”不算提到“老秦”。
 */
export function mentionedNames(
  text: string,
  names: Iterable<string>,
): Set<string> {
  const found = new Set<string>();
  let rest = text;
  const ordered = [...new Set(names)]
    .filter((name) => name.length >= MIN_NAME)
    .sort((a, b) => b.length - a.length);
  for (const name of ordered)
    if (rest.includes(name)) {
      found.add(name);
      rest = rest.replaceAll(name, "\u0000");
    }
  return found;
}

const factText = (fact: NovelFact): string =>
  [fact.subject, fact.statement, fact.quote].join("\n");

function factLabel(fact: NovelFact, people: ReadonlySet<string>): string {
  const subject = fact.subject.trim();
  if (!people.has(subject) && [...subject].length <= MAX_LABEL) return subject;
  const statement = [...fact.statement.trim().replace(/[。！？.!?]+$/u, "")];
  return statement.length <= MAX_LABEL
    ? statement.join("")
    : `${statement.slice(0, MAX_LABEL).join("")}…`;
}

const pairKey = (a: string, b: string): string =>
  [a, b].sort((x, y) => x.localeCompare(y, "zh-CN")).join("\u0000");

export function projectGraph(
  facts: readonly NovelFact[],
  timeline: readonly TimelineEntry[],
  options: ProjectOptions = {},
): FactGraph {
  const position = new Map(timeline.map((entry) => [entry.chapter, entry.index]));
  const upTo = options.upToIndex ?? timeline.length - 1;
  const aliasLinks = options.aliases ?? [];
  const visible = resolveFactNames(facts, position, upTo, aliasLinks)
    .filter(
      (fact) =>
        fact.status === "confirmed" ||
        (options.includeProposed === true && fact.status === "proposed"),
    )
    .filter((fact) => {
      const at = position.get(fact.chapter);
      return at !== undefined && at <= upTo;
    });
  const included = visible.filter(
    (fact) =>
      fact.kind === "character_state" ||
      (fact.kind === "relation" &&
        Boolean(fact.object) &&
        Boolean(fact.relation) &&
        fact.object !== fact.subject),
  );
  const at = (fact: NovelFact): number => position.get(fact.chapter) ?? 0;
  const order = (a: NovelFact, b: NovelFact): number =>
    at(a) - at(b) ||
    a.proposedAt.localeCompare(b.proposedAt) ||
    a.id.localeCompare(b.id);

  const byNode = new Map<string, NovelFact[]>();
  const touch = (name: string, fact: NovelFact) => {
    const list = byNode.get(name) ?? [];
    list.push(fact);
    byNode.set(name, list);
  };
  for (const fact of included) {
    touch(fact.subject, fact);
    if (fact.kind === "relation" && fact.object) touch(fact.object, fact);
  }
  const people: FactGraphNode[] = [...byNode.entries()]
    .map(([name, list]) => {
      const sorted = [...list].sort(order);
      const states = sorted.filter(
        (fact) => fact.kind === "character_state" && fact.subject === name,
      );
      return {
        id: name,
        kind: "person" as const,
        label: name,
        firstIndex: at(sorted[0] as NovelFact),
        pending: sorted.every((fact) => fact.status === "proposed"),
        state: states.at(-1),
        facts: sorted,
        aliases: [] as FactGraphNode["aliases"],
      };
    })
    .sort(
      (a, b) =>
        a.firstIndex - b.firstIndex || a.label.localeCompare(b.label, "zh-CN"),
    );

  // 已揭晓并入某个节点的别名（别名自己没有事实也照样显示）
  const byId = new Map(people.map((node) => [node.id, node]));
  for (const link of aliasLinks) {
    if (link.chapter) {
      const revealed = position.get(link.chapter);
      if (revealed === undefined || revealed > upTo) continue;
    }
    const target = byId.get(resolveName(link.alias, aliasLinks, position, upTo));
    if (target && target.id !== link.alias)
      target.aliases.push({
        name: link.alias,
        linkId: link.id,
        ...(link.chapter ? { chapter: link.chapter } : {}),
      });
  }

  const groups = new Map<string, NovelFact[]>();
  for (const fact of included) {
    if (fact.kind !== "relation" || !fact.object) continue;
    const key = pairKey(fact.subject, fact.object);
    groups.set(key, [...(groups.get(key) ?? []), fact]);
  }
  const relations: FactGraphEdge[] = [...groups.entries()]
    .map(([key, list]) => {
      const history = [...list].sort(order);
      const latest = history.at(-1) as NovelFact;
      return {
        id: key,
        kind: "person" as const,
        source: latest.subject,
        target: latest.object as string,
        label: latest.relation as string,
        index: at(latest),
        pending: latest.status === "proposed",
        fact: latest,
        history,
      };
    })
    .sort((a, b) => a.index - b.index || a.id.localeCompare(b.id, "zh-CN"));

  // 事件与伏笔。名单里也放进还没出场的人物：只用来占住文字，不会连过去
  const owner = new Map<string, FactGraphNode>();
  for (const node of people)
    for (const name of [node.id, ...node.aliases.map((alias) => alias.name)])
      owner.set(name, node);
  const names = new Set(owner.keys());
  for (const fact of facts)
    if (
      fact.status !== "rejected" &&
      (fact.kind === "character_state" || fact.kind === "relation")
    ) {
      names.add(fact.subject);
      if (fact.object) names.add(fact.object);
    }
  const things = visible
    .filter((fact) => fact.kind === "event" || fact.kind === "foreshadow")
    .sort(order)
    .map((fact) => ({
      fact,
      node: {
        id: fact.id,
        kind: fact.kind === "event" ? ("event" as const) : ("clue" as const),
        label: factLabel(fact, names),
        firstIndex: at(fact),
        pending: fact.status === "proposed",
        facts: [fact],
        aliases: [],
      } satisfies FactGraphNode,
    }));
  const links: FactGraphEdge[] = [];
  const connect = (
    { fact, node }: (typeof things)[number],
    target: FactGraphNode,
  ) =>
    links.push({
      id: pairKey(node.id, target.id),
      kind: node.kind,
      source: node.id,
      target: target.id,
      label: "",
      index: Math.max(node.firstIndex, target.firstIndex),
      pending: node.pending || target.pending,
      fact,
      history: [fact],
    });
  for (const thing of things) {
    const { fact, node } = thing;
    const mentioned = mentionedNames(factText(fact), names).add(fact.subject);
    for (const person of new Set([...mentioned].map((name) => owner.get(name))))
      if (person) connect(thing, person);
    // 伏笔的名字出现在某件事里，就是这件事用到了它；名字是人物的已经连到那个人
    if (
      node.kind !== "clue" ||
      fact.subject.length < MIN_NAME ||
      names.has(fact.subject)
    )
      continue;
    for (const other of things)
      if (
        other.node.kind === "event" &&
        factText(other.fact).includes(fact.subject)
      )
        connect(thing, other.node);
  }
  return {
    nodes: [...people, ...things.map((thing) => thing.node)],
    edges: [...relations, ...links],
  };
}
