import type {
  SessionSummaryState,
  SessionTurnSource,
  SummaryEntry,
} from "@wordhub/contracts";
import { ChevronRight } from "lucide-react";
import { memo, useEffect, useState } from "react";
import { cleanIpcError } from "../../lib/errors";
import { summaryKey } from "../../state/sessionSummary";
import { useWorkbench } from "../../state/store";
import {
  groupEntries,
  inactiveNote,
  summaryHeadline,
  summaryMeta,
} from "./summaryView";

type Location = { projectId: string; sessionId: string };

/** 只订阅当前会话的摘要，流式输出时不重新渲染。 */
export const SessionSummary = memo(function SessionSummary() {
  const projectId = useWorkbench((s) => s.project.id);
  const sessionId = useWorkbench((s) => s.activeSessionId);
  const online = useWorkbench(
    (s) => s.worker === "ready" || s.worker === "busy",
  );
  const state = useWorkbench((s) =>
    projectId
      ? s.sessionSummaries[summaryKey(projectId, sessionId)]
      : undefined,
  );

  // 切换会话、打开项目、后台恢复，以及从设置页回来时都重新读取
  useEffect(() => {
    void useWorkbench.getState().refreshSessionSummary(sessionId);
  }, [projectId, sessionId, online]);

  if (!projectId || !state) return null;
  return (
    <SummaryBar
      key={summaryKey(projectId, sessionId)}
      projectId={projectId}
      sessionId={sessionId}
      state={state}
    />
  );
});

function SummaryBar({
  state,
  ...location
}: Location & { state: SessionSummaryState }) {
  const [open, setOpen] = useState(false);
  const headline = summaryHeadline(state);
  if (!headline) return null;
  return (
    <details
      className="session-summary"
      data-testid="session-summary"
      onToggle={(event) => setOpen(event.currentTarget.open)}
    >
      <summary data-testid="summary-toggle">
        <ChevronRight size={13} strokeWidth={1.6} aria-hidden />
        <span>{headline.text}</span>
        {headline.updating && (
          <span className="summary-updating">正在整理…</span>
        )}
        {headline.failed && (
          <span className="summary-failed">上次整理失败</span>
        )}
      </summary>
      {open && <SummaryPanel {...location} state={state} />}
    </details>
  );
}

function SummaryPanel({
  projectId,
  sessionId,
  state,
}: Location & { state: SessionSummaryState }) {
  const [busy, setBusy] = useState(false);
  const [confirming, setConfirming] = useState(false);
  /** 失败原因显示在出错的条目旁；没有 entryId 的属于重新整理。 */
  const [failure, setFailure] = useState<{ entryId?: string; text: string }>();
  const { summary } = state;
  const entries = summary?.entries ?? [];
  const { groups, inactive } = groupEntries(entries);

  const act = async (work: () => Promise<void>, entryId?: string) => {
    if (busy) return;
    setBusy(true);
    setFailure(undefined);
    try {
      await work();
    } catch (cause) {
      setFailure({ entryId, text: cleanIpcError(cause) });
    } finally {
      setBusy(false);
    }
  };
  const setActive = (entryId: string, active: boolean) =>
    void act(
      () => useWorkbench.getState().setSummaryEntry(sessionId, entryId, active),
      entryId,
    );
  const rebuild = () => {
    setConfirming(false);
    void act(async () => {
      if (!(await useWorkbench.getState().rebuildSessionSummary(sessionId)))
        throw new Error("没有开始整理：可能正在整理，或还没有可整理的内容。");
    });
  };

  const rows = (list: SummaryEntry[]) => (
    <ul>
      {list.map((entry) => (
        <EntryRow
          key={entry.id}
          projectId={projectId}
          sessionId={sessionId}
          entry={entry}
          note={inactiveNote(entry, entries)}
          busy={busy}
          error={failure?.entryId === entry.id ? failure.text : undefined}
          onSetActive={setActive}
        />
      ))}
    </ul>
  );

  return (
    <div className="summary-panel selectable">
      {!state.enabled && (
        <p className="summary-hint">
          自动整理已在项目设置里关闭，现有摘要不会带入。
        </p>
      )}
      {state.error && (
        <p className="summary-error">上次整理失败：{state.error}</p>
      )}
      {groups.map((group) => (
        <section key={group.kind}>
          <h3>{group.title}</h3>
          {rows(group.entries)}
        </section>
      ))}
      {summary && entries.length === 0 && (
        <p className="summary-hint">已整理的内容里没有需要记下的条目。</p>
      )}
      {summary?.progress && (
        <section>
          <h3>进展</h3>
          <p className="summary-text">{summary.progress}</p>
        </section>
      )}
      {inactive.length > 0 && (
        <details className="summary-inactive" data-testid="summary-inactive">
          <summary>
            <ChevronRight size={13} strokeWidth={1.6} aria-hidden />
            已替换、已了结、已作废 · {inactive.length} 条
          </summary>
          {rows(inactive)}
        </details>
      )}
      <footer>
        {summary && (
          <p className="summary-hint">{summaryMeta(summary).join(" · ")}</p>
        )}
        {confirming ? (
          <div className="summary-confirm">
            <p>
              会从头整理本会话的全部内容，并产生少量费用。已作废的条目仍然作废。
            </p>
            <button
              type="button"
              className="btn"
              onClick={() => setConfirming(false)}
            >
              取消
            </button>
            <button
              type="button"
              className="btn"
              data-testid="summary-rebuild-confirm"
              disabled={busy || state.updating}
              onClick={rebuild}
            >
              确认重新整理
            </button>
          </div>
        ) : (
          <button
            type="button"
            className="summary-action"
            data-testid="summary-rebuild"
            disabled={busy || state.updating}
            onClick={() => setConfirming(true)}
          >
            重新整理
          </button>
        )}
        {failure && !failure.entryId && (
          <p className="summary-error" role="alert">
            {failure.text}
          </p>
        )}
      </footer>
    </div>
  );
}

function EntryRow({
  projectId,
  sessionId,
  entry,
  note,
  busy,
  error,
  onSetActive,
}: Location & {
  entry: SummaryEntry;
  note?: string;
  busy: boolean;
  error?: string;
  onSetActive: (entryId: string, active: boolean) => void;
}) {
  const [showSource, setShowSource] = useState(false);
  return (
    <li data-testid={`summary-entry-${entry.id}`} data-status={entry.status}>
      <p className="summary-text">{entry.text}</p>
      {entry.quote && <q className="summary-quote">{entry.quote}</q>}
      {note && <p className="summary-hint">{note}</p>}
      <div className="summary-actions">
        <span>第 {entry.turn} 轮</span>
        <button
          type="button"
          className="summary-action"
          data-testid={`summary-source-${entry.id}`}
          aria-expanded={showSource}
          onClick={() => setShowSource(!showSource)}
        >
          {showSource ? "收起出处" : "查看出处"}
        </button>
        {entry.status === "active" && (
          <button
            type="button"
            className="summary-action"
            data-testid={`summary-dismiss-${entry.id}`}
            title="不再带给后面的角色"
            disabled={busy}
            onClick={() => onSetActive(entry.id, false)}
          >
            作废
          </button>
        )}
        {entry.status === "dismissed" && (
          <button
            type="button"
            className="summary-action"
            data-testid={`summary-restore-${entry.id}`}
            title="重新带给后面的角色"
            disabled={busy}
            onClick={() => onSetActive(entry.id, true)}
          >
            恢复
          </button>
        )}
      </div>
      {error && (
        <p className="summary-error" role="alert">
          {error}
        </p>
      )}
      {showSource && (
        <TurnSource
          projectId={projectId}
          sessionId={sessionId}
          runId={entry.runId}
        />
      )}
    </li>
  );
}

/** 出处轮次的原文，展开时读取。 */
function TurnSource({
  projectId,
  sessionId,
  runId,
}: Location & { runId: string }) {
  const [source, setSource] = useState<SessionTurnSource>();
  const [error, setError] = useState("");

  useEffect(() => {
    let current = true;
    setSource(undefined);
    setError("");
    void window.wordhub
      ?.invoke("session.summary.source", { projectId, sessionId, runId })
      .then((result) => {
        if (current) setSource(result);
      })
      .catch((cause) => {
        if (current) setError(cleanIpcError(cause));
      });
    return () => {
      current = false;
    };
  }, [projectId, sessionId, runId]);

  if (error)
    return (
      <p className="summary-error" role="alert">
        未能读取原文：{error}
      </p>
    );
  if (!source)
    return (
      <p className="summary-hint" role="status">
        正在读取原文…
      </p>
    );
  const parts = [
    { label: "作者", text: source.user },
    { label: "答复", text: source.assistant },
    { label: "结果", text: source.outcome },
  ].filter((part) => part.text);
  return (
    <section className="summary-source" aria-label="出处原文">
      {parts.map((part) => (
        <div key={part.label}>
          <strong>{part.label}</strong>
          <p>{part.text}</p>
        </div>
      ))}
    </section>
  );
}
