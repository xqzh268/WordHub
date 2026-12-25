import { Download } from "lucide-react";
import { useEffect, useState } from "react";
import type { CommandPayloads } from "@wordhub/contracts";
import { NOVEL_PROJECT_TYPE, type NovelExportFormat } from "@wordhub/novel";
import { cleanIpcError } from "../lib/errors";
import { useWorkbench } from "../state/store";
import { m, t, tm } from "../../i18n";

type Scope = CommandPayloads["export.run"]["scope"];

const FORMAT_LABELS: Record<NovelExportFormat, string> = {
  docx: m("Word（.docx）"),
  "txt-utf8": m("文本 UTF-8"),
  "txt-gb18030": m("文本 GB18030"),
};

type Prefs = {
  body: string;
  heading: string;
  sizePt: string;
  spacing: string;
};
const DEFAULT_PREFS: Prefs = {
  // 写进 Word 的字体名，不随界面语言变
  body: "宋体",
  heading: "楷体",
  sizePt: "12",
  spacing: "1.5",
};
const STORAGE_KEY = "wordhub.export.prefs";

function loadPrefs(): Prefs {
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    return raw
      ? { ...DEFAULT_PREFS, ...(JSON.parse(raw) as Partial<Prefs>) }
      : DEFAULT_PREFS;
  } catch {
    return DEFAULT_PREFS;
  }
}

/** 导出当前章或全书。字体可选预设、本机已安装字体，也可手填字体名。 */
export function ExportPanel({
  activeChapter,
  disabled,
}: {
  activeChapter: string | null;
  disabled: boolean;
}) {
  const academic = useWorkbench((s) => s.project.kind === "academic");
  const projectId = useWorkbench((s) => s.project.id);
  const templatePath = useWorkbench((s) => s.academicConfig?.templatePath);
  const [open, setOpen] = useState(false);
  const [scope, setScope] = useState<Scope>("chapter");
  const [format, setFormat] = useState<NovelExportFormat>(
    NOVEL_PROJECT_TYPE.exportFormats[0],
  );
  const [useTemplate, setUseTemplate] = useState(true);
  const [prefs, setPrefs] = useState<Prefs>(loadPrefs);
  const [fonts, setFonts] = useState<string[]>([]);
  const [fontsState, setFontsState] = useState<"idle" | "loading" | "done">(
    "idle",
  );
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(
    null,
  );

  useEffect(() => {
    setUseTemplate(Boolean(templatePath));
  }, [templatePath]);

  useEffect(() => {
    if (!open || fontsState !== "idle" || !window.wordhub) return;
    setFontsState("loading");
    void window.wordhub
      .invoke("export.fonts", undefined)
      .then((result) =>
        setFonts([...new Set([...result.presets, ...result.installed])]),
      )
      .catch(() => undefined)
      .finally(() => setFontsState("done"));
  }, [open, fontsState]);

  const update = (patch: Partial<Prefs>) =>
    setPrefs((current) => {
      const next = { ...current, ...patch };
      try {
        window.localStorage.setItem(STORAGE_KEY, JSON.stringify(next));
      } catch {
        // 无法持久化时只在本次有效
      }
      return next;
    });

  const usingTemplate =
    academic && format === "docx" && Boolean(templatePath) && useTemplate;

  const run = async () => {
    if (!window.wordhub) return;
    setBusy(true);
    setMessage(null);
    try {
      if (usingTemplate && projectId) {
        const result = await window.wordhub.invoke(
          "academic.exportTemplateDocx",
          {
            projectId,
            scope,
            chapterPath:
              scope === "chapter" ? (activeChapter ?? undefined) : undefined,
          },
        );
        if (result.canceled) setMessage(null);
        else
          setMessage({
            ok: true,
            text: t(
              "已按模板导出 {n} 节（匹配模板 {matched} 节，追加 {appended} 节，{size} KB）：{path}",
              {
                n: result.chapters ?? 0,
                matched: result.matchedCount ?? 0,
                appended: result.appendedCount ?? 0,
                size: Math.max(1, Math.round((result.bytes ?? 0) / 1024)),
                path: result.outPath,
              },
            ),
          });
      } else {
        const result = await window.wordhub.invoke("export.run", {
          scope,
          chapterPath:
            scope === "chapter" ? (activeChapter ?? undefined) : undefined,
          format,
          fonts: { body: prefs.body.trim(), heading: prefs.heading.trim() },
          bodySizePt: Number(prefs.sizePt),
          lineSpacing: Number(prefs.spacing),
        });
        if (result.canceled) setMessage(null);
        else
          setMessage({
            ok: true,
            text: t("已导出 {n} 章（{size} KB）：{path}", {
              n: result.chapters,
              size: Math.max(1, Math.round((result.bytes ?? 0) / 1024)),
              path: result.path,
            }),
          });
      }
    } catch (error) {
      setMessage({
        ok: false,
        text: cleanIpcError(error),
      });
    } finally {
      setBusy(false);
    }
  };

  const isDocx = format === "docx";
  return (
    <div>
      <button
        type="button"
        className="btn finalize-btn"
        data-testid="export-open"
        disabled={disabled}
        aria-expanded={open}
        onClick={() => setOpen(!open)}
        title={t("导出为 Word 或纯文本")}
      >
        <Download size={13} strokeWidth={1.5} /> {t("导出")}
      </button>
      {open && (
        <div
          className="export-panel"
          role="dialog"
          aria-label={t("导出")}
          data-testid="export-panel"
        >
          <label>
            <span>{t("范围")}</span>
            <select
              className="text-input"
              value={scope}
              onChange={(event) => setScope(event.target.value as Scope)}
              aria-label={t("导出范围")}
            >
              <option value="chapter" disabled={!activeChapter}>
                {academic ? t("当前文稿") : t("当前章")}
              </option>
              <option value="book">
                {academic ? t("全部文稿") : t("全书")}
              </option>
            </select>
          </label>
          <label>
            <span>{t("格式")}</span>
            <select
              className="text-input"
              value={format}
              onChange={(event) =>
                setFormat(event.target.value as NovelExportFormat)
              }
              aria-label={t("导出格式")}
            >
              {NOVEL_PROJECT_TYPE.exportFormats.map((item) => (
                <option key={item} value={item}>
                  {t(FORMAT_LABELS[item])}
                </option>
              ))}
            </select>
          </label>
          {academic && isDocx && templatePath && (
            <div className="academic-export-template">
              <label className="toggle-row">
                <input
                  type="checkbox"
                  data-testid="export-use-template"
                  checked={useTemplate}
                  onChange={(event) => setUseTemplate(event.target.checked)}
                />
                <span>
                  {t("按 Word 模板保样式导出（{name}）", {
                    name: templatePath.split(/[\\/]/).pop(),
                  })}
                </span>
              </label>
              <p className="export-note">
                {t(
                  "保留原模板封面、页眉页脚、页边距、标题样式与目录域，导出为新文件，绝不修改原模板。",
                )}
              </p>
            </div>
          )}
          {academic && isDocx && !templatePath && (
            <p className="export-note">
              {t(
                "可在顶栏「工作区与挂载」绑定现有 Word（.docx）模板以启用保样式填充导出。",
              )}
            </p>
          )}
          {isDocx && !usingTemplate && (
            <>
              <label>
                <span>{t("正文字体")}</span>
                <input
                  className="text-input"
                  list="export-fonts"
                  value={prefs.body}
                  onChange={(event) => update({ body: event.target.value })}
                  aria-label={t("正文字体")}
                />
              </label>
              <label>
                <span>{t("标题字体")}</span>
                <input
                  className="text-input"
                  list="export-fonts"
                  value={prefs.heading}
                  onChange={(event) => update({ heading: event.target.value })}
                  aria-label={t("标题字体")}
                />
              </label>
              <datalist id="export-fonts">
                {fonts.map((name) => (
                  <option key={name} value={name} />
                ))}
              </datalist>
              <label>
                <span>{t("字号（磅）")}</span>
                <input
                  className="text-input"
                  inputMode="decimal"
                  value={prefs.sizePt}
                  onChange={(event) => update({ sizePt: event.target.value })}
                  aria-label={t("正文字号")}
                />
              </label>
              <label>
                <span>{t("行距（倍）")}</span>
                <input
                  className="text-input"
                  inputMode="decimal"
                  value={prefs.spacing}
                  onChange={(event) => update({ spacing: event.target.value })}
                  aria-label={t("行距")}
                />
              </label>
              <p className="export-note">
                {fontsState === "loading"
                  ? t("正在读取本机字体…")
                  : fonts.length > 5
                    ? t(
                        "可从本机已安装的 {n} 个字体中选择，也可直接输入字体名。",
                        { n: fonts.length },
                      )
                    : t("未能读取本机字体列表，可直接输入字体名。")}
              </p>
              <p className="export-note">
                {t(
                  "字体只写入字体名，不嵌入文件；对方电脑没有该字体时，Word 会自动改用相近字体。",
                )}
              </p>
            </>
          )}
          {!isDocx && (
            <p className="export-note">
              {format === "txt-gb18030"
                ? t(
                    "GB18030 适合只认旧编码的老软件和阅读器；现代软件请用 UTF-8。段首空两个全角空格，换行为 CRLF。",
                  )
                : t("段首空两个全角空格，换行为 CRLF。")}
            </p>
          )}
          <div className="export-actions">
            <button
              type="button"
              className="btn btn-primary"
              data-testid="export-run"
              disabled={busy || (scope === "chapter" && !activeChapter)}
              onClick={() => void run()}
            >
              {busy ? t("导出中…") : t("选择保存位置并导出")}
            </button>
          </div>
          {message && (
            <p
              className={`export-message ${message.ok ? "ok" : "bad"}`}
              role={message.ok ? "status" : "alert"}
              data-testid="export-message"
            >
              {tm(message.text)}
            </p>
          )}
        </div>
      )}
    </div>
  );
}
