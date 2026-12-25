import { ChevronRight, Moon, Sun } from "lucide-react";
import { resolveTheme, useWorkbench } from "../state/store";
import { BrandMark } from "./BrandMark";
import { t } from "../../i18n";
import { projectTitle, sessionTitle } from "../lib/names";

export function TitleBar() {
  const theme = useWorkbench((s) => s.theme);
  const setTheme = useWorkbench((s) => s.setTheme);
  const projectName = useWorkbench((s) => s.project.name);
  const session = useWorkbench(
    (s) => s.sessions.find((x) => x.id === s.activeSessionId)?.title ?? "",
  );
  const appUpdate = useWorkbench((s) => s.appUpdate);
  const openUpdateSettings = useWorkbench((s) => s.openUpdateSettings);
  const resolved = resolveTheme(theme);
  const view = useWorkbench((s) => s.view);
  const academic = useWorkbench((s) => s.project.kind === "academic");
  const current = {
    workspace: sessionTitle(session),
    references: t("参考库"),
    graph: academic ? t("概念图谱") : t("关系图谱"),
    settings: t("设置"),
  }[view];

  const updateLabel =
    appUpdate?.status === "available"
      ? t("新版本 v{version}", {
          version: appUpdate.availableVersion,
        })
      : appUpdate?.status === "downloading"
        ? t("更新中 {percent}%", {
            percent: Math.round(appUpdate.progress?.percent ?? 0),
          })
        : appUpdate?.status === "downloaded"
          ? t("重启安装 v{version}", {
              version: appUpdate.availableVersion,
            })
          : null;

  return (
    <header className="titlebar">
      <div className="titlebar-brand">
        <BrandMark size={22} />
        <span className="titlebar-name">{t("文枢")}</span>
      </div>
      <nav className="titlebar-crumb" aria-label={t("当前位置")}>
        <span>{projectTitle(projectName)}</span>
        {current && (
          <>
            <ChevronRight size={13} strokeWidth={1.5} aria-hidden="true" />
            <strong>{current}</strong>
          </>
        )}
      </nav>
      <div className="titlebar-actions">
        {updateLabel && (
          <button
            type="button"
            className="titlebar-update-pill"
            data-testid="titlebar-update-pill"
            onClick={openUpdateSettings}
          >
            {updateLabel}
          </button>
        )}
        <button
          className="icon-btn tip tip-below"
          data-tip={resolved === "dark" ? t("切换为宣纸") : t("切换为墨色")}
          aria-label={t("切换明暗主题")}
          onClick={() => setTheme(resolved === "dark" ? "light" : "dark")}
        >
          {resolved === "dark" ? (
            <Sun size={17} strokeWidth={1.5} />
          ) : (
            <Moon size={17} strokeWidth={1.5} />
          )}
        </button>
      </div>
    </header>
  );
}
