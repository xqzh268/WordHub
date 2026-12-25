import {
  ACADEMIC_SCENARIOS,
  DEFAULT_ACADEMIC_SCENARIO,
  DEFAULT_MANUSCRIPT_DIR,
  isAcademicScenario,
} from "@wordhub/academic";
import {
  FolderTree,
  GraduationCap,
  PanelsTopLeft,
  PanelLeft,
} from "lucide-react";
import { useEffect, useState } from "react";
import { Group, Panel, Separator } from "react-resizable-panels";
import { useWorkbench } from "../state/store";
import { AcademicSourcesPanel } from "./AcademicSourcesPanel";
import { ChatPane } from "./Chat";
import { LatexWorkspace } from "./LatexWorkspace";
import { PaperPane } from "./Paper";
import { SessionPanel } from "./SessionPanel";
import { m, t, tm } from "../../i18n";

type RightMode = "manuscript" | "latex";

const layouts = {
  collaborate: m("协作"),
  focus: m("专注"),
  edit: m("编辑"),
  read: m("阅读"),
  review: m("审阅"),
} as const;
export type LatexLayout = keyof typeof layouts;

export function AcademicWorkspace() {
  const id = useWorkbench((s) => s.project.id);
  return <ProjectWorkspace key={id} />;
}
function ProjectWorkspace() {
  const projectId = useWorkbench((s) => s.project.id);
  const academicConfig = useWorkbench((s) => s.academicConfig);
  const updateAcademicConfig = useWorkbench((s) => s.updateAcademicConfig);
  const storageKey = "wordhub.latex.layout." + projectId;
  const [layout, setLayout] = useState<LatexLayout>(() => {
    const saved = localStorage.getItem(storageKey);
    return saved && Object.hasOwn(layouts, saved)
      ? (saved as LatexLayout)
      : "collaborate";
  });
  const [sidebar, setSidebar] = useState(true);
  const [tools, setTools] = useState<HTMLDivElement | null>(null);
  const choose = (next: LatexLayout) => {
    setLayout(next);
    localStorage.setItem(storageKey, next);
  };
  const [savingScenario, setSavingScenario] = useState(false);
  const [sourcesOpen, setSourcesOpen] = useState(false);
  const [modeState, setModeState] = useState<{
    projectId?: string;
    mode: RightMode;
    manual: boolean;
  }>({ projectId, mode: "manuscript", manual: false });

  const rightMode: RightMode =
    modeState.projectId === projectId ? modeState.mode : "manuscript";
  const scenario = academicConfig?.scenario ?? DEFAULT_ACADEMIC_SCENARIO;
  const manuscriptDir = academicConfig?.manuscriptDir ?? DEFAULT_MANUSCRIPT_DIR;
  const mountCount = academicConfig?.mounts.length ?? 0;

  useEffect(() => {
    if (!projectId || !window.wordhub) return;
    let canceled = false;
    setModeState((current) =>
      current.projectId === projectId
        ? current
        : { projectId, mode: "manuscript", manual: false },
    );
    void Promise.all([
      window.wordhub
        .invoke("chapter.list", { projectId })
        .catch(() => ({ chapters: [] })),
      window.wordhub
        .invoke("latex.files", { projectId })
        .catch(() => ({ files: [] })),
    ]).then(([chaptersResult, latexResult]) => {
      if (canceled) return;
      const autoMode: RightMode =
        chaptersResult.chapters.length === 0 && latexResult.files.length > 0
          ? "latex"
          : "manuscript";
      setModeState((current) => {
        if (current.projectId === projectId && current.manual) return current;
        return { projectId, mode: autoMode, manual: false };
      });
    });
    return () => {
      canceled = true;
    };
  }, [projectId]);

  const selectMode = (mode: RightMode) => {
    setModeState({ projectId, mode, manual: true });
  };

  const onScenarioChange = async (value: string) => {
    if (!isAcademicScenario(value) || savingScenario) return;
    setSavingScenario(true);
    try {
      await updateAcademicConfig({ scenario: value });
    } finally {
      setSavingScenario(false);
    }
  };

  return (
    <div
      className="academic-workspace-shell"
      data-layout={rightMode === "latex" ? layout : undefined}
      data-sidebar={rightMode !== "latex" || sidebar}
      data-testid="academic-workspace"
    >
      <Group orientation="horizontal" className="workspace">
        <Panel
          defaultSize={232}
          minSize={200}
          maxSize={300}
          groupResizeBehavior="preserve-pixel-size"
          className="panel-sessions"
        >
          <SessionPanel />
        </Panel>
        <Separator className="sep" />
        <Panel
          defaultSize={390}
          minSize={300}
          maxSize={640}
          groupResizeBehavior="preserve-pixel-size"
          className="panel-chat"
        >
          <ChatPane />
        </Panel>
        <Separator className="sep" />
        <Panel minSize={380} className="panel-paper">
          <div className="academic-right-pane">
            <header className="academic-toolbar">
              {rightMode === "latex" && (
                <div className="latex-tools" ref={setTools} />
              )}
              <div className="academic-toolbar-meta">
                <GraduationCap size={15} strokeWidth={1.6} aria-hidden="true" />
                <select
                  className="academic-scenario-select"
                  data-testid="academic-scenario-select"
                  aria-label={t("学术写作场景")}
                  value={scenario}
                  disabled={!projectId || savingScenario}
                  onChange={(event) =>
                    void onScenarioChange(event.target.value)
                  }
                >
                  {ACADEMIC_SCENARIOS.map((item) => (
                    <option key={item.id} value={item.id}>
                      {tm(item.label)}
                    </option>
                  ))}
                </select>
                {rightMode === "manuscript" && (
                  <span
                    className="academic-dir-badge"
                    data-testid="academic-manuscript-dir"
                    title={t("受控文稿目录：{dir}/", {
                      dir: manuscriptDir,
                    })}
                  >
                    {t("文稿：{dir}/", { dir: manuscriptDir })}
                  </span>
                )}
              </div>
              <div className="academic-toolbar-actions">
                {rightMode === "latex" && (
                  <>
                    {(layout === "collaborate" || layout === "review") && (
                      <button
                        className="btn"
                        title={t("会话列表")}
                        aria-label={t("会话列表")}
                        aria-pressed={sidebar}
                        onClick={() => setSidebar(!sidebar)}
                      >
                        <PanelLeft size={15} />
                      </button>
                    )}
                    <label className="layout-choice" title={t("切换布局")}>
                      <PanelsTopLeft size={15} />
                      <select
                        aria-label={t("切换布局")}
                        data-testid="latex-layout"
                        value={layout}
                        onChange={(e) => choose(e.target.value as LatexLayout)}
                      >
                        {Object.entries(layouts).map(([id, label]) => (
                          <option key={id} value={id}>
                            {t(label)}
                          </option>
                        ))}
                      </select>
                    </label>
                  </>
                )}
                <button
                  type="button"
                  className={`btn academic-sources-btn${sourcesOpen ? " is-active" : ""}`}
                  aria-expanded={sourcesOpen}
                  title={t("工作区与挂载 ({n})", { n: mountCount })}
                  aria-label={t("工作区与挂载")}
                  data-testid="academic-sources-toggle"
                  disabled={!projectId}
                  onClick={() => setSourcesOpen((open) => !open)}
                >
                  <FolderTree size={13} strokeWidth={1.6} />
                  <span>
                    {mountCount > 0
                      ? t("工作区与挂载 ({n})", { n: mountCount })
                      : t("工作区与挂载")}
                  </span>
                </button>
                <div
                  className="seg"
                  role="group"
                  aria-label={t("右侧工作台模式")}
                >
                  <button
                    type="button"
                    className={rightMode === "manuscript" ? "active" : ""}
                    aria-pressed={rightMode === "manuscript"}
                    data-testid="academic-mode-manuscript"
                    onClick={() => selectMode("manuscript")}
                  >
                    {rightMode === "manuscript" && (
                      <span className="seg-pill" aria-hidden="true" />
                    )}
                    <span>{t("文稿")}</span>
                  </button>
                  <button
                    type="button"
                    className={rightMode === "latex" ? "active" : ""}
                    aria-pressed={rightMode === "latex"}
                    data-testid="academic-mode-latex"
                    onClick={() => selectMode("latex")}
                  >
                    {rightMode === "latex" && (
                      <span className="seg-pill" aria-hidden="true" />
                    )}
                    <span>LaTeX</span>
                  </button>
                </div>
              </div>
            </header>
            {sourcesOpen && projectId && (
              <AcademicSourcesPanel onClose={() => setSourcesOpen(false)} />
            )}
            <div className="academic-right-body">
              {rightMode === "manuscript" ? (
                <PaperPane />
              ) : (
                <div className="academic-latex-host">
                  {projectId && (
                    <LatexWorkspace
                      projectId={projectId}
                      tools={tools}
                      layout={layout}
                      choose={choose}
                    />
                  )}
                </div>
              )}
            </div>
          </div>
        </Panel>
      </Group>
    </div>
  );
}
