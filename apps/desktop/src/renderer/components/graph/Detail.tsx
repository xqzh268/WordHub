import type {
  AliasLink,
  FactGraph,
  FactGraphEdge,
  FactGraphNode,
  NovelFact,
  TimelineEntry,
} from "@wordhub/contracts";
import { useMemo } from "react";
import { useWorkbench } from "../../state/store";
import { Aliases } from "./Aliases";
import { ImpactView } from "./ImpactView";
import { graphImpact } from "./impact";
import {
  FactItem,
  GRAPH_KINDS,
  JumpButton,
  kindGroupLabels,
  pendingLabel,
} from "./shared";
import { chapterText, m, t } from "../../../i18n";

const FIRST_SEEN = {
  person: m("首次出场于{chapter}"),
  event: m("发生于{chapter}"),
  clue: m("埋下于{chapter}"),
};

/** 节点概要：它是什么、与谁有关、出自哪里。人物、事件与伏笔共用。 */
export function NodeDetail({
  graph,
  node,
  timeline,
  position,
  aliases,
  allNames,
  academic,
  impactOn,
  onImpact,
  onPick,
}: {
  graph: FactGraph;
  node: FactGraphNode;
  timeline: readonly TimelineEntry[];
  position: number;
  aliases: readonly AliasLink[];
  allNames: readonly string[];
  academic: boolean;
  impactOn: boolean;
  onImpact(): void;
  onPick(id: string): void;
}) {
  const decide = useWorkbench((s) => s.decideFacts);
  const labels = kindGroupLabels(academic);
  const person = node.kind === "person";
  const links = useMemo(() => {
    const byId = new Map(graph.nodes.map((item) => [item.id, item]));
    return graph.edges.flatMap((edge) => {
      const id =
        edge.source === node.id
          ? edge.target
          : edge.target === node.id
            ? edge.source
            : undefined;
      const other = id === undefined ? undefined : byId.get(id);
      return other ? [{ edge, other }] : [];
    });
  }, [graph, node.id]);
  const impact = useMemo(
    () => graphImpact(graph, node, timeline),
    [graph, node, timeline],
  );
  const statement = person ? node.state?.statement : node.facts[0]?.statement;
  const pending = [
    ...new Set(
      [...node.facts, ...links.flatMap(({ edge }) => edge.history)]
        .filter((fact) => fact.status === "proposed")
        .map((fact) => fact.id),
    ),
  ];
  const first = timeline[node.firstIndex]?.label;
  return (
    <div className="graph-detail-body" data-testid="node-detail">
      <header>
        <h2>{node.label}</h2>
        {statement && (
          <p
            className="graph-lead"
            data-testid={person ? "node-state" : undefined}
          >
            {statement}
          </p>
        )}
        <p className="graph-meta">
          {pendingLabel(
            t(
              academic && person
                ? m("首次出现于{chapter}")
                : FIRST_SEEN[node.kind],
              { chapter: first && chapterText(first) },
            ),
            node.pending,
          )}
        </p>
      </header>
      <div className="graph-actions">
        <button
          type="button"
          className="btn"
          aria-pressed={impactOn}
          onClick={onImpact}
          data-testid="graph-impact-toggle"
        >
          {t("改动会牵动谁")}
        </button>
        {pending.length > 0 && !impactOn && (
          <button
            type="button"
            className="btn"
            onClick={() => void decide(pending, "confirm")}
            data-testid="graph-confirm-related"
          >
            {t("确认相关的全部（{n}）", { n: pending.length })}
          </button>
        )}
      </div>
      {impactOn ? (
        <ImpactView
          node={node}
          impact={impact}
          academic={academic}
          onPick={onPick}
        />
      ) : (
        <>
          {GRAPH_KINDS.map((kind) => (
            <LinkList
              key={kind}
              title={person && kind === "person" ? t("关系") : labels[kind]}
              links={links.filter(({ other }) => other.kind === kind)}
              onPick={onPick}
            />
          ))}
          {person && !node.pending && (
            <details className="graph-alias" data-testid="alias-fold">
              <summary>
                {academic ? t("其实是同一个概念？") : t("其实是同一个人？")}
              </summary>
              <Aliases
                key={node.id}
                node={node}
                timeline={timeline}
                position={position}
                links={aliases}
                allNames={allNames}
                academic={academic}
              />
            </details>
          )}
          <section>
            <h3>{t("出处")}</h3>
            <ul className="graph-facts">
              {node.facts.map((fact) => (
                <FactItem key={fact.id} fact={fact} quoteOnly={!person} />
              ))}
            </ul>
          </section>
        </>
      )}
    </div>
  );
}

/** 这条连线说的是什么：关系写全变化过程，事件与伏笔本身就是名字。 */
const changes = (edge: FactGraphEdge): string =>
  edge.kind === "person"
    ? edge.history
        .map((fact: NovelFact) => fact.relation ?? "")
        .filter((name, index, all) => name !== all[index - 1])
        .reduce(
          (before, after) =>
            before ? t("{before}，后来是{after}", { before, after }) : after,
          "",
        )
    : "";

function LinkList({
  title,
  links,
  onPick,
}: {
  title: string;
  links: ReadonlyArray<{ edge: FactGraphEdge; other: FactGraphNode }>;
  onPick(id: string): void;
}) {
  if (links.length === 0) return null;
  return (
    <section>
      <h3>{title}</h3>
      <ul className="graph-links">
        {links.map(({ edge, other }) => (
          <li key={edge.id} className={edge.pending ? "pending" : ""}>
            <button
              type="button"
              className="graph-link"
              onClick={() => onPick(other.id)}
              data-testid="graph-link"
            >
              <strong>{other.label}</strong> <span>{changes(edge)}</span>
            </button>
            <JumpButton
              chapter={
                (other.kind === "person" ? edge.fact : other.facts[0]!).chapter
              }
            />
          </li>
        ))}
      </ul>
    </section>
  );
}
