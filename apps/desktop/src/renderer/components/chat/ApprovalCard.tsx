import { Check, CircleAlert } from "lucide-react";
import { useWorkbench } from "../../state/store";
import type { ChatItem } from "../../state/types";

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
      <span className="approval-edit-label">{label}</span>
      <pre>{text || <em>（删除）</em>}</pre>
      {omitted ? (
        <span className="approval-edit-omitted">
          后面还有 {omitted} 字未显示
        </span>
      ) : null}
    </div>
  );
}

export function ApprovalCard({ item }: { item: ApprovalItem }) {
  const resolve = useWorkbench((s) => s.resolveApproval);
  const title = item.edits
    ? `${item.title} · 共修改 ${item.edits.length} 处`
    : item.title;
  return (
    <>
      <span className="approval-mark" aria-hidden="true">
        <CircleAlert size={16} strokeWidth={1.75} />
      </span>
      <div
        className={`approval ${item.resolved ? "resolved" : ""}`}
        role="group"
        aria-label={title}
      >
        <h3>{title}</h3>
        <p>{item.body}</p>
        {item.path && (
          <p className="approval-path">
            路径：<code>{item.path}</code>
            {typeof item.contentLength === "number" &&
              ` · ${item.contentLength}字`}
            {item.diff &&
              ` · 差异 +${item.diff.addedLines}/-${item.diff.removedLines}行`}
          </p>
        )}
        {item.preview && <pre className="approval-preview">{item.preview}</pre>}
        {item.edits && (
          <ol className="approval-edits" aria-label="逐处改动">
            {item.edits.map((edit, index) => (
              <li key={index}>
                <span className="approval-edit-no">第 {index + 1} 处</span>
                <EditSide
                  kind="old"
                  label="改前"
                  text={edit.old}
                  omitted={edit.oldOmitted}
                />
                <EditSide
                  kind="new"
                  label="改后"
                  text={edit.new}
                  omitted={edit.newOmitted}
                />
              </li>
            ))}
          </ol>
        )}
        {item.resolved?.includes("过期") ? (
          <div className="approval-actions">
            <span className="approval-done">审批已过期</span>
            <button
              className="btn btn-primary"
              onClick={() => resolve(item.id, "重新发起")}
            >
              重新发起
            </button>
          </div>
        ) : item.resolved ? (
          <p className="approval-done">
            <Check size={14} strokeWidth={2} aria-hidden="true" />
            已裁决：{item.resolved}
          </p>
        ) : (
          <div className="approval-actions">
            {item.options.map((option, index) => (
              <button
                key={option}
                className={index === 0 ? "btn btn-primary" : "btn"}
                onClick={() => resolve(item.id, option)}
              >
                {option}
              </button>
            ))}
          </div>
        )}
      </div>
    </>
  );
}
