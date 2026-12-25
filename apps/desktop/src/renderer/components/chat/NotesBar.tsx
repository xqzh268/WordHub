import type { ProjectDecision, SessionSummaryState } from "@wordhub/contracts";
import { ChevronRight } from "lucide-react";
import { memo, type ReactNode, useEffect, useId, useState } from "react";
import { summaryKey } from "../../state/sessionSummary";
import { useWorkbench } from "../../state/store";
import { DecisionsPanel } from "./DecisionsPanel";
import { decisionsHeadline } from "./decisionView";
import { SummaryPanel } from "./SessionSummary";
import { summaryHeadline } from "./summaryView";
import { t } from "../../../i18n";

/** 聊天顶部的项目决定与会话摘要。只订阅这两项，流式输出时不重新渲染。 */
export const NotesBar = memo(function NotesBar() {
  const projectId = useWorkbench((s) => s.project.id);
  const sessionId = useWorkbench((s) => s.activeSessionId);
  const online = useWorkbench(
    (s) => s.worker === "ready" || s.worker === "busy",
  );
  const summary = useWorkbench((s) =>
    projectId
      ? s.sessionSummaries[summaryKey(projectId, sessionId)]
      : undefined,
  );
  const decisions = useWorkbench((s) =>
    projectId ? s.decisions[projectId] : undefined,
  );

  // 切换会话、打开项目、后台恢复，以及从设置页回来时都重新读取
  useEffect(() => {
    void useWorkbench.getState().refreshSessionSummary(sessionId);
  }, [projectId, sessionId, online]);
  useEffect(() => {
    void useWorkbench.getState().refreshDecisions();
  }, [projectId, online]);

  if (!projectId) return null;
  return (
    <Notes
      key={summaryKey(projectId, sessionId)}
      projectId={projectId}
      sessionId={sessionId}
      summary={summary}
      decisions={decisions}
    />
  );
});

const NO_DECISIONS: ProjectDecision[] = [];

function Notes({
  projectId,
  sessionId,
  summary,
  decisions = NO_DECISIONS,
}: {
  projectId: string;
  sessionId: string;
  summary?: SessionSummaryState;
  decisions?: ProjectDecision[];
}) {
  const [open, setOpen] = useState<"decisions" | "summary">();
  const panelId = useId();
  const toggle = (name: "decisions" | "summary") =>
    setOpen(open === name ? undefined : name);
  const decisionsText = decisionsHeadline(decisions);
  const headline = summaryHeadline(summary);
  if (!decisionsText && !headline) return null;

  return (
    <div className="chat-notes">
      {decisionsText && (
        <NotesToggle
          testId="decisions-toggle"
          panelId={panelId}
          open={open === "decisions"}
          onToggle={() => toggle("decisions")}
        >
          <span>{decisionsText}</span>
        </NotesToggle>
      )}
      {summary && headline && (
        <div
          className={`session-summary ${open === "summary" ? "open" : ""}`}
          data-testid="session-summary"
        >
          <NotesToggle
            testId="summary-toggle"
            panelId={panelId}
            open={open === "summary"}
            onToggle={() => toggle("summary")}
          >
            <span>{headline.text}</span>
            {headline.updating && (
              <span className="summary-updating">{t("正在整理…")}</span>
            )}
            {headline.failed && (
              <span className="summary-failed">{t("上次整理失败")}</span>
            )}
          </NotesToggle>
          {open === "summary" && (
            <SummaryPanel
              id={panelId}
              projectId={projectId}
              sessionId={sessionId}
              state={summary}
              decisions={decisions}
            />
          )}
        </div>
      )}
      {decisionsText && open === "decisions" && (
        <DecisionsPanel
          id={panelId}
          projectId={projectId}
          decisions={decisions}
        />
      )}
    </div>
  );
}

function NotesToggle({
  testId,
  panelId,
  open,
  onToggle,
  children,
}: {
  testId: string;
  panelId: string;
  open: boolean;
  onToggle: () => void;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      className="notes-toggle"
      data-testid={testId}
      aria-expanded={open}
      aria-controls={open ? panelId : undefined}
      onClick={onToggle}
    >
      <ChevronRight size={13} strokeWidth={1.6} aria-hidden />
      <span className="notes-label">{children}</span>
    </button>
  );
}
