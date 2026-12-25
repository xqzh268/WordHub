import { ChevronRight } from "lucide-react";
import { useEffect, useState } from "react";
import { textLang } from "../../lib/lang";
import { useWorkbench } from "../../state/store";
import { INTAKE_CHOICES } from "../../state/choices";
import type { ChatItem } from "../../state/types";
import { t, tm } from "../../../i18n";

type QuestionItem = Extract<ChatItem, { kind: "question" }>;

export function DraftCard({
  item,
}: {
  item: Extract<ChatItem, { kind: "draft" }>;
}) {
  const academic = useWorkbench((s) => s.project.kind === "academic");
  return (
    <div className="approval" data-testid="draft-card">
      <h3>
        {item.status !== "ready"
          ? t("纲领草稿")
          : item.source === "model"
            ? t("纲领草稿 · 模型生成")
            : t("纲领草稿 · 问答整理")}
      </h3>
      {item.status === "generating" ? (
        <p className="draft-note">
          {academic
            ? t(
                "正在结合代码仓与模板骨架生成学术大纲、研究设定、术语与符号表和写作规范，请稍候……",
              )
            : t(
                "正在根据你的回答生成大纲、人物档案、设定词典和文风基准，通常需要两三分钟……",
              )}
        </p>
      ) : (
        <>
          {item.error && (
            <p className="draft-note warn">
              {item.source === "template"
                ? t(
                    "模型没能生成草稿（{error}），下面是按你的回答直接整理的基础版本。",
                    { error: tm(item.error) },
                  )
                : tm(item.error)}
            </p>
          )}
          <p className="draft-note">
            {t(
              "这些文档确认后才会写入项目设定集（.wordhub/bible/）。标注“（建议）”的是模型替你补全的部分。",
            )}
          </p>
          {item.documents.map((doc, index) => (
            <details
              key={doc.file}
              className="draft-doc"
              open={index === 0}
              data-testid="draft-doc"
            >
              <summary>
                <ChevronRight size={13} strokeWidth={1.6} aria-hidden />
                {tm(doc.title)}
              </summary>
              <pre lang={textLang(doc.content)}>{doc.content}</pre>
            </details>
          ))}
        </>
      )}
    </div>
  );
}

export function QuestionCard({ item }: { item: QuestionItem }) {
  const answer = useWorkbench((s) => s.answerQuestion);
  const drafting = useWorkbench((s) =>
    s.sessions.some((session) =>
      session.items.some(
        (entry) =>
          entry.kind === "draft" &&
          entry.intakeId === item.intakeId &&
          entry.status === "generating",
      ),
    ),
  );
  const confirm = useWorkbench((s) => s.confirmIntake);
  const [value, setValue] = useState(item.value ?? "");
  const [editing, setEditing] = useState(!item.resolved);
  useEffect(() => {
    setValue(item.value ?? "");
    setEditing(!item.resolved);
  }, [item.value, item.resolved]);
  const submit = (next: string) => {
    if (item.key === "confirm" && next === INTAKE_CHOICES.confirm)
      void confirm(item);
    else if (next === INTAKE_CHOICES.edit) setEditing(true);
    else void answer(item, next);
  };
  return (
    <div
      className={`approval question-card ${item.resolved && !editing ? "resolved" : ""}`}
    >
      <h3>{item.level === 1 ? t("纲领 · 必答") : t("纲领 · 可选")}</h3>
      <p>{tm(item.prompt)}</p>
      {item.resolved && !editing ? (
        <div className="approval-actions">
          <p className="question-answer">
            {!item.value
              ? t("已跳过")
              : item.options.includes(item.value)
                ? tm(item.value)
                : item.value}
          </p>
          <button className="btn" onClick={() => setEditing(true)}>
            {t("修改")}
          </button>
        </div>
      ) : item.key === "confirm" ? (
        <div className="approval-actions">
          {item.options.map((option, index) => (
            <button
              key={option}
              className={index === 0 ? "btn btn-primary" : "btn"}
              disabled={drafting && option !== INTAKE_CHOICES.edit}
              onClick={() => submit(option)}
            >
              {tm(option)}
            </button>
          ))}
        </div>
      ) : (
        <>
          <textarea
            value={value}
            rows={2}
            placeholder={
              item.required ? t("请填写后继续") : t("可以填写，也可以跳过")
            }
            onChange={(event) => setValue(event.target.value)}
          />
          <div className="approval-actions">
            <button
              className="btn btn-primary"
              disabled={item.required && !value.trim()}
              onClick={() => submit(value)}
            >
              {t("继续")}
            </button>
            {item.options.map((option) => (
              <button
                key={option}
                className="btn"
                onClick={() =>
                  submit(option === INTAKE_CHOICES.skip ? "" : option)
                }
              >
                {tm(option)}
              </button>
            ))}
          </div>
        </>
      )}
    </div>
  );
}
