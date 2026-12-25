import {
  FACT_KIND_LABELS,
  type GraphKind,
  type NovelFact,
} from "@wordhub/contracts";
import { chapterBasenameWithoutExtension } from "@wordhub/novel";
import { type ReactNode, useState } from "react";
import { useWorkbench } from "../../state/store";

export const GRAPH_KINDS = ["person", "event", "clue"] as const;

export const kindLabels = (academic: boolean): Record<GraphKind, string> => ({
  person: academic ? "概念" : "人物",
  event: "事件",
  clue: "伏笔",
});

export const chapterLabel = chapterBasenameWithoutExtension;

/** 回到工作台并打开这一章。 */
export function JumpButton({
  chapter,
  children,
}: {
  chapter: string;
  children?: ReactNode;
}) {
  const selectChapter = useWorkbench((s) => s.selectChapter);
  const setView = useWorkbench((s) => s.setView);
  const setPaperTab = useWorkbench((s) => s.setPaperTab);
  return (
    <button
      type="button"
      className="graph-jump"
      aria-label={children ? undefined : `打开${chapterLabel(chapter)}`}
      onClick={() => {
        void selectChapter(chapter);
        setPaperTab("paper");
        setView("workspace");
      }}
      data-testid="graph-jump"
    >
      {children ?? chapterLabel(chapter)}
    </button>
  );
}

/** 一条事实：类别、章节、陈述与原文；待确认的可以当场决定。 */
export function FactItem({
  fact,
  quoteOnly,
}: {
  fact: NovelFact;
  /** 陈述已经写在别处，只列原文 */
  quoteOnly?: boolean;
}) {
  const decide = useWorkbench((s) => s.decideFacts);
  const pending = fact.status === "proposed";
  return (
    <li
      className={`graph-fact ${pending ? "pending" : ""}`}
      data-testid="graph-fact"
      data-fact={fact.id}
    >
      <div className="graph-fact-head">
        <span>
          {FACT_KIND_LABELS[fact.kind]}
          {pending && "，待确认"}
        </span>
        <JumpButton chapter={fact.chapter} />
      </div>
      {!quoteOnly && (
        <p>
          {fact.kind === "relation" &&
            `${fact.subject}与${fact.object}：${fact.relation}。`}
          {fact.statement}
        </p>
      )}
      <q>{fact.quote}</q>
      {pending && (
        <div className="graph-actions">
          <button
            type="button"
            className="btn"
            onClick={() => void decide([fact.id], "confirm")}
            data-testid={`graph-confirm-${fact.id}`}
          >
            确认
          </button>
          <button
            type="button"
            className="btn"
            onClick={() => void decide([fact.id], "reject")}
            data-testid={`graph-reject-${fact.id}`}
          >
            驳回
          </button>
        </div>
      )}
    </li>
  );
}

/** 安静的文字按钮；点了先在原位问一句，再执行。 */
export function AskButton({
  children,
  question,
  action,
  onConfirm,
  testId,
}: {
  children: ReactNode;
  question: string;
  action: string;
  onConfirm(): void;
  testId: string;
}) {
  const [asking, setAsking] = useState(false);
  if (!asking)
    return (
      <button
        type="button"
        onClick={() => setAsking(true)}
        data-testid={testId}
      >
        {children}
      </button>
    );
  return (
    <span className="graph-ask" role="group" aria-label={question}>
      {question}
      <button
        type="button"
        // 键盘操作时焦点跟到确认按钮上
        ref={(el) => el?.focus()}
        onClick={() => {
          setAsking(false);
          onConfirm();
        }}
        data-testid={`${testId}-yes`}
      >
        {action}
      </button>
      <button type="button" onClick={() => setAsking(false)}>
        取消
      </button>
    </span>
  );
}
