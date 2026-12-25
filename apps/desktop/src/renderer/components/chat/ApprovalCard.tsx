import { Check } from "lucide-react";
import { textLang } from "../../lib/lang";
import { useWorkbench } from "../../state/store";
import { CHOICES } from "../../state/choices";
import type { ChatItem } from "../../state/types";
import { t, tm } from "../../../i18n";
import { rich } from "../../../i18n/rich";

type ApprovalItem = Extract<ChatItem, { kind: "approval" }>;

function EditSide({
  label,
  text,
  omitted,
  kind,
}: {
  label: string;
  text: string;
  omitted?: number;
  kind: "old" | "new";
}) {
  return (
    <div className={`approval-edit-side ${kind}`}>
      <span className="approval-">{label}</span>
      <pre lang={textLang(text)}>{text || <em>{t("（删除）")}</em>}</pre>
      {omitted ? (
        <span className="approval-edit-omitted">
          {t("后面还有 {omitted} 字未显示", { omitted })}
        </span>
      ) : null}
    </div>
  );
}

export function ApprovalCard({ item }: { item: ApprovalItem }) {
  const resolve = useWorkbench((s) => s.resolveApproval);
  const title = item.edits
    ? t("{title} · 共修改 {n} 处", {
        title: tm(item.title),
        n: item.edits.length,
      })
    : tm(item.title);
  return (
    <div
      className={`approval ${item.resolved ? "resolved" : ""}`}
      role="group"
      aria-label={title}
    >
      <h3>{title}</h3>
      <p>{tm(item.body)}</p>
      {item.path && (
        <p className="approval-path">
          {rich("路径：<1>{path}</1>", [(path) => <code>{path}</code>], {
            path: item.path,
          })}
          {typeof item.contentLength === "number" &&
            ` · ${t("{n}字", { n: item.contentLength })}`}
          {item.diff &&
            ` · ${t("差异 +{added}/-{removed}行", {
              added: item.diff.addedLines,
              removed: item.diff.removedLines,
            })}`}
        </p>
      )}
      {item.preview && (
        <pre className="approval-preview" lang={textLang(item.preview)}>
          {item.preview}
        </pre>
      )}
      {item.edits && (
        <ol className="approval-edits" aria-label={t("逐处改动")}>
          {item.edits.map((edit, index) => (
            <li key={index}>
              <span className="approval-edit-no">
                {t("第 {n} 处", { n: index + 1 })}
              </span>
              <EditSide
                kind="old"
                label={t("改前")}
                text={edit.old}
                omitted={edit.oldOmitted}
              />
              <EditSide
                kind="new"
                label={t("改后")}
                text={edit.new}
                omitted={edit.newOmitted}
              />
            </li>
          ))}
        </ol>
      )}
      {item.resolved?.includes("过期") ? (
        <div className="approval-actions">
          <span className="approval-done">{t("审批已过期")}</span>
          <button
            className="btn btn-primary"
            onClick={() => resolve(item.id, CHOICES.retry)}
          >
            {t("重新发起")}
          </button>
        </div>
      ) : item.resolved ? (
        <p className="approval-done">
          <Check size={14} strokeWidth={2} aria-hidden="true" />
          {t("已裁决：{resolved}", { resolved: tm(item.resolved) })}
        </p>
      ) : (
        <div className="approval-actions">
          {item.options.map((option, index) => (
            <button
              key={option}
              className={index === 0 ? "btn btn-primary" : "btn"}
              onClick={() => resolve(item.id, option)}
            >
              {tm(option)}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
