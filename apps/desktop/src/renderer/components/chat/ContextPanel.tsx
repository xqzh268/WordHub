import { ChevronRight } from "lucide-react";
import type { ContextEntry } from "../../state/contextManifest";
import { t, tm } from "../../../i18n";
import { formatNumber } from "../../../i18n/format";

function sourceName(entry: ContextEntry): string {
  switch (entry.id) {
    case "current-prompt":
      return t("本轮指令");
    case "session-history":
      return t("本会话问答");
    case "session-summary":
      return t("会话摘要");
    case "project-decisions":
      return t("项目决定");
    case "user-attachments":
      return t("附件");
    default:
      switch (entry.kind) {
        case "outline":
          return entry.id === "academic-brief" ? t("项目说明") : t("大纲");
        case "bible":
          return t("设定");
        case "memory":
          return t("项目记忆");
        case "document":
          return t("正文");
        case "recent":
          return t("近期对话");
        default:
          return t("补充资料");
      }
  }
}

function detail(entry: ContextEntry): string | undefined {
  if (entry.id === "current-prompt") return undefined;
  if (entry.id === "session-history" && entry.includedTurns !== undefined)
    return t("沿用 {n} 轮", { n: entry.includedTurns });
  if (entry.id === "session-summary")
    return [
      t("整理了 {n} 轮", { n: entry.coveredTurns ?? 0 }),
      t("带入 {n} 条", { n: entry.entries ?? 0 }),
    ].join(" · ");
  if (entry.id === "project-decisions")
    return t("带入 {n} 条", { n: entry.entries ?? 0 });
  return entry.sourcePath ? tm(entry.sourcePath) : entry.id;
}

/** 历史、摘要与项目决定的省略、节选有专门说明，不再重复计为“已裁剪”。 */
const isShortened = (entry: ContextEntry) =>
  !!entry.truncated &&
  !entry.omittedTurns &&
  !entry.excerptedTurns &&
  !entry.omittedEntries;

export function ContextPanel({ entries }: { entries: ContextEntry[] }) {
  const history = entries.find((entry) => entry.id === "session-history");
  const summary = entries.find((entry) => entry.id === "session-summary");
  const decisions = entries.some((entry) => entry.id === "project-decisions");
  const total = entries.reduce((sum, entry) => sum + entry.estimatedTokens, 0);
  const shortened = entries.filter(isShortened).length;

  return (
    <details className="context-panel">
      <summary>
        <ChevronRight size={13} strokeWidth={1.6} aria-hidden />
        <span>{t("查看上下文")}</span>
        {history?.includedTurns !== undefined && (
          <span>
            {t("沿用 {n} 轮", {
              n: history.includedTurns,
            })}
          </span>
        )}
        {decisions && <span>{t("含项目决定")}</span>}
        {summary && <span>{t("含会话摘要")}</span>}
        <span>{t("约 {n} token", { n: formatNumber(total) })}</span>
        {!!history?.excerptedTurns && (
          <span className="context-note">{t("上一轮已节选")}</span>
        )}
        {!!history?.omittedTurns && (
          <span className="context-note">
            {t("{n} 轮未带入", {
              n: history.omittedTurns,
            })}
          </span>
        )}
        {shortened > 0 && (
          <span className="context-note">
            {t("{n} 项已裁剪", { n: shortened })}
          </span>
        )}
      </summary>
      <ul className="context-list">
        {entries.map((entry, index) => (
          <li key={`${entry.id}-${index}`}>
            <span>{sourceName(entry)}</span>
            <span className="context-source">
              {detail(entry)}
              {!!entry.omittedEntries && (
                <span className="context-note">
                  {" "}
                  {t("{n} 条未带入", {
                    n: entry.omittedEntries,
                  })}
                </span>
              )}
              {isShortened(entry) && (
                <span className="context-note">
                  {" "}
                  {entry.estimatedTokens ? t("已裁剪") : t("未带入")}
                </span>
              )}
            </span>
            <span className="context-tokens">
              {formatNumber(entry.estimatedTokens)}
              {entry.tokenBudget !== undefined && (
                <span> / {formatNumber(entry.tokenBudget)}</span>
              )}
            </span>
          </li>
        ))}
      </ul>
      <p>{t("仅估算清单中的文本，斜线后为该项上限。实际用量见模型回报。")}</p>
    </details>
  );
}
