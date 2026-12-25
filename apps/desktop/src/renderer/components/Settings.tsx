import type { CommandResults, ThemePreference } from "@wordhub/contracts";
import { Monitor, Moon, Sun, Cable, PenLine, Palette } from "lucide-react";
import { motion } from "motion/react";
import { type CSSProperties, useCallback, useEffect, useState } from "react";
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
import { type LocalePreference, m, t } from "../../i18n";
import { rich } from "../../i18n/rich";

type ModelData = CommandResults["settings.models"];

const TABS: Array<{ id: SettingsTab; label: string; Icon: typeof Sun }> = [
  { id: "models", Icon: Cable, label: m("服务商与模型") },
  { id: "writing", Icon: PenLine, label: m("写作与引擎") },
  { id: "appearance", Icon: Palette, label: m("外观与关于") },
];

const THEMES: { id: ThemePreference; label: string; Icon: typeof Sun }[] = [
  { id: "light", label: m("宣纸"), Icon: Sun },
  { id: "dark", label: m("墨"), Icon: Moon },
  { id: "system", label: m("跟随系统"), Icon: Monitor },
];

/** 看中英文字形用的示例，不翻译。 */
const SAMPLE = "暮鼓三百声，坊门次第而闭。The night begins.";

const LOCALES: { id: LocalePreference; label: string }[] = [
  { id: "system", label: m("跟随系统") },
  // 语言名各用自己的语言写
  { id: "zh", label: "中文" },
  { id: "en", label: "English" },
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
    name: m("学术"),
    hint: m("Source Serif 4 · 思源宋体"),
    sample: SAMPLE,
    family: "var(--font-serif)",
  },
  {
    id: "literary",
    name: m("文艺"),
    hint: m("Newsreader · 霞鹜文楷"),
    sample: SAMPLE,
    family: "var(--font-literary)",
  },
];

export function SettingsView() {
  const theme = useWorkbench((s) => s.theme);
  const reading = useWorkbench((s) => s.reading);
  const locale = useWorkbench((s) => s.locale);
  const setTheme = useWorkbench((s) => s.setTheme);
  const setLocale = useWorkbench((s) => s.setLocale);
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
          <h1>{t("设置")}</h1>
        </header>

        <nav
          className="settings-tabs"
          role="tablist"
          aria-orientation="vertical"
          aria-label={t("设置分区")}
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
                <item.Icon size={16} strokeWidth={1.6} aria-hidden="true" />
                <span>{t(item.label)}</span>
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
              <h2>{t("外观")}</h2>
              <div className="field">
                <div className="field-label">
                  <strong>{t("主题")}</strong>
                  <span>{t("宣纸适合白天，墨适合夜里。")}</span>
                </div>
                <div className="seg" role="radiogroup" aria-label={t("主题")}>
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
                      <span>{t(label)}</span>
                    </button>
                  ))}
                </div>
              </div>

              <div className="field">
                <div className="field-label">
                  <strong>{t("界面语言")}</strong>
                  <span>{t("只影响界面，写作用什么语言由你决定。")}</span>
                </div>
                <div
                  className="seg"
                  role="radiogroup"
                  aria-label={t("界面语言")}
                >
                  {LOCALES.map(({ id, label }) => (
                    <button
                      key={id}
                      role="radio"
                      aria-checked={locale === id}
                      className={locale === id ? "active" : ""}
                      onClick={() => setLocale(id)}
                      data-testid={`locale-${id}`}
                    >
                      {locale === id && (
                        <motion.span
                          layoutId="locale-pill"
                          className="seg-pill"
                          transition={{
                            type: "spring",
                            stiffness: 420,
                            damping: 36,
                          }}
                        />
                      )}
                      <span>{id === "system" ? t(label) : label}</span>
                    </button>
                  ))}
                </div>
              </div>

              <div className="field">
                <div className="field-label">
                  <strong>{t("阅读字体")}</strong>
                  <span>{t("作用于纸面正文与 Agent 的长回复。")}</span>
                </div>
                <div
                  className="reading-cards"
                  role="radiogroup"
                  aria-label={t("阅读字体")}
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
                        lang="zh-CN"
                        style={
                          { "--font-read": option.family } as CSSProperties
                        }
                      >
                        {option.sample}
                      </span>
                      <span className="reading-meta">
                        <strong>{t(option.name)}</strong>
                        <span>{t(option.hint)}</span>
                      </span>
                    </button>
                  ))}
                </div>
              </div>
            </section>

            <AppUpdateSettings />

            <section className="panel-section">
              <h2>{t("关于")}</h2>
              <p>
                {rich(
                  "文枢 WordHub <1>{version}</1> · 以 AGPL-3.0 开源。",
                  [
                    (version) => (
                      <span className="mono" data-testid="about-version">
                        {version}
                      </span>
                    ),
                  ],
                  { version: appUpdate?.currentVersion ?? "0.1.0-alpha.0" },
                )}
              </p>
              <p className="section-note">
                {t(
                  "字体：Inter、Source Serif 4、Newsreader、思源宋体 / 黑体、霞鹜文楷、JetBrains Mono，均为 OFL 许可。",
                )}
              </p>
            </section>
          </div>
        )}
      </div>
    </div>
  );
}
