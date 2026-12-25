import type { FactGraphNode } from "@wordhub/contracts";
import { useWorkbench } from "../../state/store";
import { type Impact, reviewRequest } from "./impact";
import { chapterLabel, GRAPH_KINDS, JumpButton } from "./shared";
import { t } from "../../../i18n";
import { rich } from "../../../i18n/rich";

/** 改动会牵动谁：直接牵动的人与事，以及要回头核对的章节与原文。 */
export function ImpactView({
  node,
  impact,
  academic,
  onPick,
}: {
  node: FactGraphNode;
  impact: Impact;
  academic: boolean;
  onPick(id: string): void;
}) {
  const setComposer = useWorkbench((s) => s.setComposer);
  const setView = useWorkbench((s) => s.setView);
  const params = {
    near: impact.near.length,
    far: impact.far.length,
    label: node.label,
  };
  const titles = {
    person: academic ? t("直接牵动的概念") : t("直接牵动的人物"),
    event: t("直接牵动的事件"),
    clue: t("直接牵动的伏笔"),
  };
  const askReviewer = () => {
    const request = reviewRequest(node, impact, academic);
    // 作者没发出去的草稿接在后面，不冲掉
    const draft = useWorkbench.getState().composer.trim();
    setComposer(
      !draft || draft.startsWith(request)
        ? draft || request
        : `${request}\n${draft}`,
    );
    setView("workspace");
  };
  return (
    <div className="graph-impact" data-testid="graph-impact">
      <p className="graph-lead">
        {impact.far.length > 0
          ? rich(
              "改动“{label}”，直接牵动 <1>{near}</1> 处，再往外还有 <1>{far}</1> 处。",
              [(n) => <strong>{n}</strong>],
              params,
            )
          : rich(
              "改动“{label}”，直接牵动 <1>{n}</1> 处。",
              [(n) => <strong>{n}</strong>],
              { n: params.near, label: node.label },
            )}
      </p>
      <button
        type="button"
        className="btn btn-primary"
        onClick={askReviewer}
        data-testid="impact-review"
      >
        {t("请评审核对这些章节")}
      </button>
      {GRAPH_KINDS.map((kind) => {
        const near = impact.near.filter((item) => item.kind === kind);
        return near.length === 0 ? null : (
          <section key={kind}>
            <h3>{titles[kind]}</h3>
            <ul className="graph-names">
              {near.map((item) => (
                <li key={item.id}>
                  <button
                    type="button"
                    onClick={() => onPick(item.id)}
                    data-testid="impact-near"
                  >
                    {item.label}
                  </button>
                </li>
              ))}
            </ul>
          </section>
        );
      })}
      {impact.chapters.map(({ chapter, facts }) => (
        <section key={chapter} data-testid="impact-chapter">
          <h3>{chapterLabel(chapter)}</h3>
          <ul className="graph-quotes">
            {facts.map((fact) => (
              <li key={fact.id}>
                <JumpButton chapter={chapter}>
                  <q>{fact.quote}</q>
                </JumpButton>
              </li>
            ))}
          </ul>
        </section>
      ))}
    </div>
  );
}
