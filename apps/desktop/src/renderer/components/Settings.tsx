import type { CommandResults, ThemePreference } from "@wordhub/contracts";
import { Monitor, Moon, Sun, Cable, PenLine, Palette } from "lucide-react";
import { motion } from "motion/react";
import { useCallback, useEffect, useState } from "react";
import {
  type ReadingFont,
  type SettingsTab,
  useWorkbench,
} from "../state/store";
import { AppUpdateSettings } from "./AppUpdateSettings";
import { LatexEngineSettings } from "./LatexEngineSettings";
import { ModelAssignmentSection } from "./ModelAssignmentSection";
import { ProjectWritingSettings } from "./ProjectWritingSettings";
import { ProviderSettings } from "./ProviderSettings";

type ModelData = CommandResults["settings.models"];

const TABS: Array<{ id: SettingsTab; label: string; Icon: typeof Sun }> = [
  { id: "models", Icon: Cable, label: "服务商与模型" },
  { id: "writing", Icon: PenLine, label: "写作与引擎" },
  { id: "appearance", Icon: Palette, label: "外观与关于" },
];

const THEMES: { id: ThemePreference; label: string; Icon: typeof Sun }[] = [
  { id: "light", label: "宣纸", Icon: Sun },
  { id: "dark", label: "墨", Icon: Moon },
  { id: "system", label: "跟随系统", Icon: Monitor },
];

const READINGS: {
  id: ReadingFont;
  name: string;
  hint: string;
  sample: string;
  family: string;
}[] = [
  {
    id: "serif",
    name: "学术",
    hint: "Source Serif 4 · 思源宋体",
    sample: "暮鼓三百声，坊门次第而闭。The night begins.",
    family: "var(--font-serif)",
  },
  {
    id: "literary",
    name: "文艺",
    hint: "Newsreader · 霞鹜文楷",
    sample: "暮鼓三百声，坊门次第而闭。The night begins.",
    family: "var(--font-literary)",
  },
];

export function SettingsView() {
  const theme = useWorkbench((s) => s.theme);
  const reading = useWorkbench((s) => s.reading);
  const setTheme = useWorkbench((s) => s.setTheme);
  const setReading = useWorkbench((s) => s.setReading);
  const academic = useWorkbench((s) => s.project.kind === "academic");
  const projectId = useWorkbench((s) => s.project.id);
  const projectFolder = useWorkbench((s) => s.project.folder);
  const tab = useWorkbench((s) => s.settingsTab);
  const setTab = useWorkbench((s) => s.setSettingsTab);
  const appUpdate = useWorkbench((s) => s.appUpdate);
  const [modelData, setModelData] = useState<ModelData | null>(null);
  const reloadModels = useCallback(() => {
    void window.wordhub
      ?.invoke("settings.models", undefined)
      .then((result) => setModelData(result))
      .catch(() => undefined);
  }, []);
  const modelsVersion = useWorkbench((s) => s.modelsVersion);
  const bumpModels = useWorkbench((s) => s.bumpModels);
  useEffect(reloadModels, [
    reloadModels,
    modelsVersion,
    projectId,
    projectFolder,
    academic,
  ]);

  return (
    <div className="settings-page selectable" data-testid="settings">
      <div className="settings-inner">
        <header className="page-head">
          <h1>设置</h1>
        </header>

        <nav
          className="settings-tabs"
          role="tablist"
          aria-orientation="vertical"
          aria-label="设置分区"
          onKeyDown={(event) => {
            const keys = ["ArrowUp", "ArrowDown", "Home", "End"];
            if (!keys.includes(event.key)) return;
            event.preventDefault();
            const i = TABS.findIndex((t) => t.id === tab);
            const next =
              TABS[
                event.key === "Home"
                  ? 0
                  : event.key === "End"
                    ? TABS.length - 1
                    : (i + (event.key === "ArrowUp" ? -1 : 1) + TABS.length) %
                      TABS.length
              ];
            if (next) {
              setTab(next.id);
              document.getElementById("settings-tab-" + next.id)?.focus();
            }
          }}
        >
          {TABS.map((item) => {
            const active = tab === item.id;
            return (
              <button
                key={item.id}
                type="button"
                role="tab"
                id={"settings-tab-" + item.id}
                aria-controls={"section-" + item.id}
                tabIndex={active ? 0 : -1}
                aria-selected={active}
                data-testid={`settings-tab-${item.id}`}
                className={`settings-tab ${active ? "active" : ""}`}
                onClick={() => setTab(item.id)}
              >
                {active && (
                  <motion.span
                    layoutId="settings-tab-pill"
                    className="settings-tab-pill"
                    transition={{
                      type: "spring",
                      stiffness: 420,
                      damping: 36,
                    }}
                  />
                )}
                <item.Icon size={16} strokeWidth={1.6} aria-hidden="true" />
                <span>{item.label}</span>
              </button>
            );
          })}
        </nav>

        {tab === "models" && (
          <div
            role="tabpanel"
            id="section-models"
            aria-labelledby="settings-tab-models"
          >
            <ProviderSettings onChanged={bumpModels} />
            <ModelAssignmentSection
              modelData={modelData}
              academic={academic}
              onChanged={bumpModels}
            />
          </div>
        )}

        {tab === "writing" && (
          <div
            role="tabpanel"
            id="section-writing"
            aria-labelledby="settings-tab-writing"
          >
            <ProjectWritingSettings key={projectId} projectId={projectId} />
            <LatexEngineSettings />
          </div>
        )}

        {tab === "appearance" && (
          <div
            role="tabpanel"
            id="section-appearance"
            aria-labelledby="settings-tab-appearance"
          >
            <section className="panel-section">
              <h2>外观</h2>
              <div className="field">
                <div className="field-label">
                  <strong>主题</strong>
                  <span>宣纸适合白天，墨适合夜里。</span>
                </div>
                <div className="seg seg-lg" role="radiogroup" aria-label="主题">
                  {THEMES.map(({ id, label, Icon }) => (
                    <button
                      key={id}
                      role="radio"
                      aria-checked={theme === id}
                      className={theme === id ? "active" : ""}
                      onClick={() => setTheme(id)}
                      data-testid={`theme-${id}`}
                    >
                      {theme === id && (
                        <motion.span
                          layoutId="theme-pill"
                          className="seg-pill"
                          transition={{
                            type: "spring",
                            stiffness: 420,
                            damping: 36,
                          }}
                        />
                      )}
                      <Icon size={15} strokeWidth={1.5} />
                      <span>{label}</span>
                    </button>
                  ))}
                </div>
              </div>

              <div className="field">
                <div className="field-label">
                  <strong>阅读字体</strong>
                  <span>作用于纸面正文与 Agent 的长回复。</span>
                </div>
                <div
                  className="reading-cards"
                  role="radiogroup"
                  aria-label="阅读字体"
                >
                  {READINGS.map((option) => (
                    <button
                      key={option.id}
                      role="radio"
                      aria-checked={reading === option.id}
                      className={`reading-card ${reading === option.id ? "active" : ""}`}
                      onClick={() => setReading(option.id)}
                      data-testid={`reading-${option.id}`}
                    >
                      <span
                        className="reading-sample"
                        style={{ fontFamily: option.family }}
                      >
                        {option.sample}
                      </span>
                      <span className="reading-meta">
                        <strong>{option.name}</strong>
                        <span>{option.hint}</span>
                      </span>
                    </button>
                  ))}
                </div>
              </div>
            </section>

            <AppUpdateSettings />

            <section className="panel-section about">
              <h2>关于</h2>
              <p>
                文枢 WordHub{" "}
                <span className="mono" data-testid="about-version">
                  {appUpdate?.currentVersion ?? "0.1.0-alpha.0"}
                </span>{" "}
                · 以 AGPL-3.0 开源。
              </p>
              <p className="section-note">
                字体：Inter、Source Serif 4、Newsreader、Fraunces、思源宋体 /
                黑体、霞鹜文楷、JetBrains Mono，均为 OFL 许可。
              </p>
            </section>
          </div>
        )}
      </div>
    </div>
  );
}
