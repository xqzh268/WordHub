import { useState } from "react";
import type {
  AliasLink,
  FactGraphNode,
  TimelineEntry,
} from "@wordhub/contracts";
import { chapterPathLabel } from "@wordhub/novel";
import { cleanIpcError } from "../../lib/errors";
import { useWorkbench } from "../../state/store";
import { chapterText, t, tm } from "../../../i18n";
import { rich } from "../../../i18n/rich";

/**
 * 别名合并：同一个人在不同章节用了不同的称呼（“黑衣人”其实是“萧某”）。
 * 由作者说明，并指明读者在哪一章得知——揭晓之前图上仍是两个人物，之后合成一个。
 */
export function Aliases({
  node,
  timeline,
  position,
  links,
  allNames,
  academic,
}: {
  node: FactGraphNode;
  timeline: readonly TimelineEntry[];
  position: number;
  links: readonly AliasLink[];
  /** 图上出现过的全部人物名（含还没登场的） */
  allNames: readonly string[];
  academic: boolean;
}) {
  const projectId = useWorkbench((s) => s.project.id);
  const refreshFacts = useWorkbench((s) => s.refreshFacts);
  const current = timeline[position];
  const [target, setTarget] = useState("");
  const [chapter, setChapter] = useState<string | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  const taken = new Set(links.map((link) => link.alias));
  const options = allNames.filter(
    (name) =>
      name !== node.id &&
      !node.aliases.some((alias) => alias.name === name) &&
      // 已经是别人的别名的名字不再作为合并目标，免得绕成链
      !taken.has(name),
  );
  const intoThis = links.filter((link) => link.canonical === node.id);
  const thisInto = links.filter((link) => link.alias === node.id);
  const reveal = chapter ?? current?.chapter ?? "";

  const run = async (action: () => Promise<unknown>) => {
    setBusy(true);
    setError("");
    try {
      await action();
      await refreshFacts();
    } catch (cause) {
      setError(cleanIpcError(cause));
    } finally {
      setBusy(false);
    }
  };
  const label = (link: AliasLink): string =>
    link.chapter
      ? t("{chapter}揭晓", {
          chapter: chapterText(chapterPathLabel(link.chapter)),
        })
      : t("一直是同一人");

  return (
    <section data-testid="aliases">
      <ul className="alias-list">
        {intoThis.map((link) => (
          <li key={link.id} data-testid="alias-item">
            <span>
              {rich(
                "也称 <1>{name}</1>（{when}）",
                [(name) => <strong>{name}</strong>],
                { name: link.alias, when: label(link) },
              )}
            </span>
            <button
              type="button"
              className="btn"
              disabled={busy}
              onClick={() =>
                void run(async () => {
                  if (projectId && window.wordhub)
                    await window.wordhub.invoke("graph.aliasUnlink", {
                      projectId,
                      aliasId: link.id,
                    });
                })
              }
              data-testid={`alias-unlink-${link.id}`}
            >
              {t("取消")}
            </button>
          </li>
        ))}
        {thisInto.map((link) => (
          <li key={link.id} data-testid="alias-item">
            <span>
              {rich(
                "其实是 <1>{name}</1>（{when}）",
                [(name) => <strong>{name}</strong>],
                { name: link.canonical, when: label(link) },
              )}
            </span>
            <button
              type="button"
              className="btn"
              disabled={busy}
              onClick={() =>
                void run(async () => {
                  if (projectId && window.wordhub)
                    await window.wordhub.invoke("graph.aliasUnlink", {
                      projectId,
                      aliasId: link.id,
                    });
                })
              }
              data-testid={`alias-unlink-${link.id}`}
            >
              {t("取消")}
            </button>
          </li>
        ))}
      </ul>
      {thisInto.length === 0 && options.length > 0 && (
        <form
          className="alias-form"
          onSubmit={(event) => {
            event.preventDefault();
            if (!target || !projectId || !window.wordhub) return;
            void run(async () => {
              await window.wordhub?.invoke("graph.aliasLink", {
                projectId,
                alias: node.id,
                canonical: target,
                ...(reveal ? { chapter: reveal } : {}),
              });
              setTarget("");
            });
          }}
        >
          <label>
            <span>{t("“{name}”其实是", { name: node.id })}</span>
            <select
              className="text-input"
              value={target}
              onChange={(event) => setTarget(event.target.value)}
              data-testid="alias-target"
            >
              <option value="">
                {academic ? t("选择概念…") : t("选择人物…")}
              </option>
              {options.map((name) => (
                <option key={name} value={name}>
                  {name}
                </option>
              ))}
            </select>
          </label>
          <label>
            <span>{t("读者得知于")}</span>
            <select
              className="text-input"
              value={reveal}
              onChange={(event) => setChapter(event.target.value)}
              data-testid="alias-chapter"
            >
              <option value="">{t("一直是同一人")}</option>
              {timeline.map((entry) => (
                <option key={entry.chapter} value={entry.chapter}>
                  {chapterText(entry.label)}
                </option>
              ))}
            </select>
          </label>
          <button
            type="submit"
            className="btn"
            disabled={busy || !target}
            data-testid="alias-link"
          >
            {t("合并")}
          </button>
        </form>
      )}
      {error && (
        <p className="refs-message bad" role="alert" data-testid="alias-error">
          {tm(error)}
        </p>
      )}
    </section>
  );
}
