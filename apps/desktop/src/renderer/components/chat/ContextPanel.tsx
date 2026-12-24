import { ChevronRight } from "lucide-react";
import type { ContextEntry } from "../../state/contextManifest";

const numbers = new Intl.NumberFormat("zh-CN");

function sourceName(entry: ContextEntry): string {
  switch (entry.id) {
    case "current-prompt":
      return "本轮指令";
    case "session-history":
      return "本会话问答";
    case "session-summary":
      return "会话摘要";
    case "project-decisions":
      return "项目决定";
    case "user-attachments":
      return "附件";
    default:
      switch (entry.kind) {
        case "outline":
          return entry.id === "academic-brief" ? "项目说明" : "大纲";
        case "bible":
          return "设定";
        case "memory":
          return "项目记忆";
        case "document":
          return "正文";
        case "recent":
          return "近期对话";
        default:
          return "补充资料";
      }
  }
}

function detail(entry: ContextEntry): string | undefined {
  if (entry.id === "current-prompt") return undefined;
  if (entry.id === "session-history" && entry.includedTurns !== undefined)
    return `沿用 ${entry.includedTurns} 轮`;
  if (entry.id === "session-summary")
    return `整理了 ${entry.coveredTurns ?? 0} 轮 · 带入 ${entry.entries ?? 0} 条`;
  if (entry.id === "project-decisions") return `带入 ${entry.entries ?? 0} 条`;
  return entry.sourcePath || entry.id;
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
        <span>查看上下文</span>
        {history?.includedTurns !== undefined && (
          <span>沿用 {history.includedTurns} 轮</span>
        )}
        {decisions && <span>含项目决定</span>}
        {summary && <span>含会话摘要</span>}
        <span>约 {numbers.format(total)} token</span>
        {!!history?.excerptedTurns && (
          <span className="context-note">上一轮已节选</span>
        )}
        {!!history?.omittedTurns && (
          <span className="context-note">{history.omittedTurns} 轮未带入</span>
        )}
        {shortened > 0 && (
          <span className="context-note">{shortened} 项已裁剪</span>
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
                  {entry.omittedEntries} 条未带入
                </span>
              )}
              {isShortened(entry) && (
                <span className="context-note">
                  {entry.estimatedTokens ? " 已裁剪" : " 未带入"}
                </span>
              )}
            </span>
            <span className="context-tokens">
              {numbers.format(entry.estimatedTokens)}
              {entry.tokenBudget !== undefined && (
                <span> / {numbers.format(entry.tokenBudget)}</span>
              )}
            </span>
          </li>
        ))}
      </ul>
      <p>仅估算清单中的文本，斜线后为该项上限。实际用量见模型回报。</p>
    </details>
  );
}
