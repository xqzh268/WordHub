import type { ProjectDecision } from "@wordhub/contracts";
import { ChevronRight } from "lucide-react";
import { useState } from "react";
import { cleanIpcError } from "../../lib/errors";
import { useWorkbench } from "../../state/store";
import { DecisionForm, useFormToggle } from "./DecisionForm";
import { groupDecisions } from "./decisionView";
import { TurnSource } from "./TurnSource";
import { t, tm } from "../../../i18n";

type Guard = (work: () => Promise<unknown>) => Promise<void>;

export function DecisionsPanel({
  id,
  projectId,
  decisions,
}: {
  id: string;
  projectId: string;
  decisions: ProjectDecision[];
}) {
  const [busy, setBusy] = useState(false);
  const adding = useFormToggle();
  const { groups, retired } = groupDecisions(decisions);

  /** 同一时间只做一件事；失败交给发起的那一处显示。 */
  const guard: Guard = async (work) => {
    setBusy(true);
    try {
      await work();
    } finally {
      setBusy(false);
    }
  };
  const rows = (list: ProjectDecision[]) => (
    <ul>
      {list.map((decision) => (
        <DecisionRow
          key={decision.id}
          projectId={projectId}
          decision={decision}
          busy={busy}
          guard={guard}
        />
      ))}
    </ul>
  );

  return (
    <div id={id} className="summary-panel selectable">
      <p>{t("作者确认的定稿，所有会话和角色都会遵守。")}</p>
      {groups.map((group) => (
        <section key={group.kind}>
          <h3>{tm(group.title)}</h3>
          {rows(group.decisions)}
        </section>
      ))}
      {retired.length > 0 && (
        <details className="summary-inactive" data-testid="decisions-inactive">
          <summary>
            <ChevronRight size={13} strokeWidth={1.6} aria-hidden />
            {t("已撤回 · {n} 条", { n: retired.length })}
          </summary>
          {rows(retired)}
        </details>
      )}
      <footer>
        {adding.open ? (
          <DecisionForm
            busy={busy}
            onSave={(text, kind) =>
              guard(() => useWorkbench.getState().addDecision({ text, kind }))
            }
            onClose={() => adding.setOpen(false)}
          />
        ) : (
          <button
            ref={adding.trigger}
            type="button"
            className="summary-action"
            data-testid="decision-add"
            disabled={busy}
            onClick={() => adding.setOpen(true)}
          >
            {t("新增一条")}
          </button>
        )}
      </footer>
    </div>
  );
}

function DecisionRow({
  projectId,
  decision,
  busy,
  guard,
}: {
  projectId: string;
  decision: ProjectDecision;
  busy: boolean;
  guard: Guard;
}) {
  const { id, kind, text, status, source } = decision;
  const [showSource, setShowSource] = useState(false);
  const [error, setError] = useState("");
  const editing = useFormToggle();

  const setStatus = (next: ProjectDecision["status"]) => {
    setError("");
    void guard(() =>
      useWorkbench.getState().updateDecision(id, { status: next }),
    ).catch((cause) => setError(cleanIpcError(cause)));
  };

  return (
    <li data-testid={`decision-${id}`} data-status={status}>
      {editing.open ? (
        <DecisionForm
          text={text}
          kind={kind}
          busy={busy}
          onSave={async (nextText, nextKind) => {
            if (nextText === text && nextKind === kind) return;
            await guard(() =>
              useWorkbench.getState().updateDecision(id, {
                ...(nextText === text ? {} : { text: nextText }),
                ...(nextKind === kind ? {} : { kind: nextKind }),
              }),
            );
          }}
          onClose={() => editing.setOpen(false)}
        />
      ) : (
        <>
          <p className="summary-text">{text}</p>
          <div className="summary-actions">
            <span>{id}</span>
            {source && (
              <button
                type="button"
                className="summary-action"
                data-testid={`decision-source-${id}`}
                aria-expanded={showSource}
                onClick={() => setShowSource(!showSource)}
              >
                {showSource ? t("收起出处") : t("查看出处")}
              </button>
            )}
            {status === "active" ? (
              <>
                <button
                  ref={editing.trigger}
                  type="button"
                  className="summary-action"
                  data-testid={`decision-edit-${id}`}
                  disabled={busy}
                  onClick={() => {
                    setError("");
                    editing.setOpen(true);
                  }}
                >
                  {t("修改")}
                </button>
                <button
                  type="button"
                  className="summary-action"
                  data-testid={`decision-retire-${id}`}
                  title={t("不再带给任何会话")}
                  disabled={busy}
                  onClick={() => setStatus("retired")}
                >
                  {t("撤回")}
                </button>
              </>
            ) : (
              <button
                type="button"
                className="summary-action"
                data-testid={`decision-restore-${id}`}
                title={t("重新带给所有会话")}
                disabled={busy}
                onClick={() => setStatus("active")}
              >
                {t("恢复")}
              </button>
            )}
          </div>
        </>
      )}
      {error && (
        <p className="summary-error" role="alert">
          {tm(error)}
        </p>
      )}
      {source && showSource && (
        <TurnSource
          projectId={projectId}
          sessionId={source.sessionId}
          runId={source.runId}
          quote={source.quote}
        />
      )}
    </li>
  );
}
