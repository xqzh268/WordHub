import { AnimatePresence, MotionConfig, motion } from "motion/react";
import { useEffect, useLayoutEffect } from "react";
import { Group, Panel, Separator } from "react-resizable-panels";
import type { AppEvent } from "@wordhub/contracts";
import { AcademicWorkspace } from "./components/AcademicWorkspace";
import { ChatPane } from "./components/Chat";
import { PaperPane } from "./components/Paper";
import { GraphView } from "./components/graph/Graph";
import { ReferencesView } from "./components/References";
import { Rail } from "./components/Rail";
import { SessionPanel } from "./components/SessionPanel";
import { SettingsView } from "./components/Settings";
import { TitleBar } from "./components/TitleBar";
import { batchDeltas } from "./state/deltaBatch";
import { resolveTheme, useWorkbench } from "./state/store";
import { localeTag, resolveLocale, setLocale } from "../i18n";

function useThemeSync() {
  const theme = useWorkbench((s) => s.theme);
  const reading = useWorkbench((s) => s.reading);

  useEffect(() => {
    const media = window.matchMedia("(prefers-color-scheme: dark)");
    const apply = () => {
      const resolved = resolveTheme(theme);
      document.documentElement.dataset.theme = resolved;
      void window.wordhub?.invoke("app.setTheme", {
        preference: theme,
        resolved,
      });
    };
    apply();
    media.addEventListener("change", apply);
    return () => media.removeEventListener("change", apply);
  }, [theme]);

  useEffect(() => {
    document.documentElement.dataset.reading = reading;
  }, [reading]);
}

/** 界面语言。组件在渲染时取文案，所以要先定下语言，再渲染带 key 的子树。 */
function useLocale() {
  const preference = useWorkbench((s) => s.locale);
  const locale = resolveLocale(preference, navigator.language);
  setLocale(locale);
  useLayoutEffect(() => {
    document.documentElement.lang = localeTag(locale);
    void window.wordhub?.invoke("app.setLocale", { locale });
  }, [locale]);
  return locale;
}

function useBackend() {
  useEffect(() => {
    const api = window.wordhub;
    if (!api) return;
    const handle = batchDeltas(useWorkbench.getState().handleEvent);
    const unsubscribe = api.subscribe(handle);
    void api
      .invoke("workspace.getSnapshot", undefined)
      .then((snapshot) =>
        handle({
          type: "workspace.snapshot",
          payload: snapshot,
        } satisfies AppEvent),
      )
      .then(() => api.invoke("workspace.getSnapshot", undefined))
      .then((snapshot) =>
        handle({
          type: "worker.state",
          payload: { state: snapshot.worker },
        } satisfies AppEvent),
      );
    void api
      .invoke("app.updateState", undefined)
      .then((updateState) =>
        handle({
          type: "app.update",
          payload: updateState,
        } satisfies AppEvent),
      )
      .catch(() => undefined);
    return unsubscribe;
  }, []);
}

function Workspace() {
  return (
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
        defaultSize={470}
        minSize={360}
        maxSize={640}
        groupResizeBehavior="preserve-pixel-size"
        className="panel-chat"
      >
        <ChatPane />
      </Panel>
      <Separator className="sep" />
      <Panel minSize={380} className="panel-paper">
        <PaperPane />
      </Panel>
    </Group>
  );
}

/** 后台订阅与状态留在外层，切换语言只重新挂载界面，不影响正在进行的运行。 */
export function App() {
  useThemeSync();
  useBackend();
  return <Shell key={useLocale()} />;
}

function Shell() {
  const view = useWorkbench((s) => s.view);
  const academic = useWorkbench((s) => s.project.kind === "academic");

  return (
    <MotionConfig reducedMotion="user">
      <div className="app">
        <TitleBar />
        <div className="app-body">
          <Rail />
          <main className="stage">
            <AnimatePresence mode="wait" initial={false}>
              <motion.div
                key={view}
                className="stage-view"
                initial={{ opacity: 0, y: 6 }}
                animate={{ opacity: 1, y: 0 }}
                exit={{ opacity: 0 }}
                transition={{ duration: 0.18, ease: [0.22, 1, 0.36, 1] }}
              >
                {view === "workspace" &&
                  (academic ? <AcademicWorkspace /> : <Workspace />)}
                {view === "references" && <ReferencesView />}
                {view === "graph" && <GraphView />}
                {view === "settings" && <SettingsView />}
              </motion.div>
            </AnimatePresence>
          </main>
        </div>
      </div>
    </MotionConfig>
  );
}
