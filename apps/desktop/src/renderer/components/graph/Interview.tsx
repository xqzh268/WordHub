import { Fragment, useRef, useState } from "react";
import type { CommandResults } from "@wordhub/contracts";
import { chapterPathLabel } from "@wordhub/novel";
import { cleanIpcError } from "../../lib/errors";
import { useWorkbench } from "../../state/store";
import { chapterText, t, tm } from "../../../i18n";
import { rich } from "../../../i18n/rich";

type Basis = CommandResults["graph.interview"]["basis"][number];
export type Mode = "character" | "author";
export type Turn = {
  role: "user" | "character";
  text: string;
  basis?: Basis[];
  warnings?: string[];
  tokens?: number;
};
export type Talk = { mode: Mode; turns: Turn[]; savedAs?: string };
export const emptyTalk = (): Talk => ({ mode: "character", turns: [] });

/** 把回答里的 [F#] 标注换成上标序号；没有对应依据的标注直接去掉。 */
function CitedText({ turn }: { turn: Turn }) {
  const order = new Map((turn.basis ?? []).map((item, i) => [item.ref, i + 1]));
  const parts = turn.text.split(/(\[F\d+\])/u);
  return (
    <>
      {parts.map((part, index) => {
        const ref = /^\[(F\d+)\]$/u.exec(part)?.[1];
        if (!ref) return <Fragment key={`${index}-${part}`}>{part}</Fragment>;
        const number = order.get(ref);
        const basis = turn.basis?.find((item) => item.ref === ref);
        return number ? (
          <sup
            key={`${index}-${ref}`}
            className="cite"
            title={t("{chapter}：{text}", {
              chapter: chapterText(chapterPathLabel(basis?.chapter ?? "")),
              text: basis?.statement,
            })}
          >
            {number}
          </sup>
        ) : null;
      })}
    </>
  );
}

export function Interview({
  node,
  chapter,
  chapterLabel,
  talk,
  setTalk,
}: {
  node: string;
  chapter: string;
  chapterLabel: string;
  talk: Talk;
  setTalk: (update: (current: Talk) => Talk) => void;
}) {
  const projectId = useWorkbench((s) => s.project.id);
  const [draft, setDraft] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const log = useRef<HTMLDivElement>(null);

  const scroll = () =>
    requestAnimationFrame(() =>
      log.current?.lastElementChild?.scrollIntoView({ block: "nearest" }),
    );

  const send = async () => {
    const question = draft.trim();
    if (!question || busy || !projectId || !window.wordhub) return;
    setBusy(true);
    setError("");
    const history = talk.turns.map(({ role, text }) => ({ role, text }));
    setTalk((current) => ({
      ...current,
      turns: [...current.turns, { role: "user", text: question }],
    }));
    setDraft("");
    scroll();
    try {
      const result = await window.wordhub.invoke("graph.interview", {
        projectId,
        node,
        chapter,
        mode: talk.mode,
        question,
        history,
      });
      setTalk((current) => ({
        ...current,
        savedAs: undefined,
        turns: [
          ...current.turns,
          {
            role: "character",
            text: result.answer,
            basis: result.basis,
            warnings: result.warnings,
            tokens: result.usage.total,
          },
        ],
      }));
      scroll();
    } catch (cause) {
      setError(cleanIpcError(cause));
      // 这一问没有得到回答：把问题放回输入框，对话里不留悬空的提问
      setTalk((current) => ({ ...current, turns: current.turns.slice(0, -1) }));
      setDraft(question);
    } finally {
      setBusy(false);
    }
  };

  const save = async () => {
    if (!projectId || !window.wordhub || talk.turns.length === 0) return;
    try {
      const result = await window.wordhub.invoke("graph.interviewSave", {
        projectId,
        node,
        chapter,
        mode: talk.mode,
        turns: talk.turns.map((turn) => ({
          role: turn.role,
          text: turn.text.replace(/\[F\d+\]/gu, ""),
          basis: turn.basis?.map(
            (item) => `${chapterPathLabel(item.chapter)}：${item.statement}`,
          ),
        })),
      });
      setTalk((current) => ({ ...current, savedAs: result.path }));
    } catch (cause) {
      setError(cleanIpcError(cause));
    }
  };

  return (
    <div className="interview" data-testid="interview">
      <p className="graph-note" data-testid="interview-scope">
        {rich(
          "以截至{chapter}时的<1>{name}</1>的身份回答。只依据已确认的事实，不知道的事会说不知道。",
          [(name) => <strong>{name}</strong>],
          { chapter: chapterLabel, name: node },
        )}
      </p>
      <div className="interview-modes" role="group" aria-label={t("采访模式")}>
        {(
          [
            ["character", t("采访（人物口吻）")],
            ["author", t("作者（分析动机）")],
          ] as const
        ).map(([mode, label]) => (
          <button
            key={mode}
            type="button"
            className="btn"
            aria-pressed={talk.mode === mode}
            onClick={() => setTalk((current) => ({ ...current, mode }))}
            data-testid={`interview-mode-${mode}`}
          >
            {label}
          </button>
        ))}
      </div>
      <div className="interview-log" ref={log} data-testid="interview-log">
        {talk.turns.length === 0 && (
          <p className="graph-note">
            {t(
              "试着问问：你当时为什么这么做？你怎么看待某某？接下来你打算怎么办？",
            )}
          </p>
        )}
        {talk.turns.map((turn, index) => (
          <div
            key={`${index}-${turn.role}`}
            className={`turn ${turn.role}`}
            data-testid="interview-turn"
          >
            <b>{turn.role === "user" ? t("作者") : node}</b>
            <p>
              <CitedText turn={turn} />
            </p>
            {turn.basis && turn.basis.length > 0 && (
              <ol className="interview-basis" data-testid="interview-basis">
                {turn.basis.map((item) => (
                  <li key={item.ref}>
                    <span>{chapterText(chapterPathLabel(item.chapter))}</span>{" "}
                    {item.statement}
                    <q>{item.quote}</q>
                  </li>
                ))}
              </ol>
            )}
            {turn.warnings?.map((warning) => (
              <p
                key={warning}
                className="interview-warning"
                role="alert"
                data-testid="interview-warning"
              >
                {tm(warning)}
              </p>
            ))}
          </div>
        ))}
        {busy && (
          <p className="graph-note" data-testid="interview-busy">
            {t("{name}正在想……", { name: node })}
          </p>
        )}
      </div>
      {error && (
        <p
          className="refs-message bad"
          role="alert"
          data-testid="interview-error"
        >
          {tm(error)}
        </p>
      )}
      <form
        className="interview-form"
        onSubmit={(event) => {
          event.preventDefault();
          void send();
        }}
      >
        <textarea
          className="text-input"
          rows={2}
          value={draft}
          maxLength={1000}
          placeholder={t("向{name}提问…", { name: node })}
          aria-label={t("采访问题")}
          data-testid="interview-input"
          onChange={(event) => setDraft(event.target.value)}
          onKeyDown={(event) => {
            if (
              event.key === "Enter" &&
              !event.shiftKey &&
              !event.nativeEvent.isComposing
            ) {
              event.preventDefault();
              void send();
            }
          }}
        />
        <button
          type="submit"
          className="btn btn-primary"
          disabled={busy || !draft.trim()}
          data-testid="interview-send"
        >
          {t("提问")}
        </button>
      </form>
      <div className="graph-actions">
        <button
          type="button"
          className="btn"
          disabled={talk.turns.length === 0}
          onClick={() => void save()}
          data-testid="interview-save"
        >
          {t("保存对话")}
        </button>
        <button
          type="button"
          className="btn"
          disabled={talk.turns.length === 0 || busy}
          onClick={() => setTalk(() => ({ ...emptyTalk(), mode: talk.mode }))}
          data-testid="interview-clear"
        >
          {t("清空")}
        </button>
        {talk.savedAs && (
          <span className="interview-saved" data-testid="interview-saved">
            {t("已保存：{path}", { path: talk.savedAs })}
          </span>
        )}
      </div>
      <p className="graph-note">
        {t(
          "回答由模型根据已确认事实生成，不是正文，也不会改变设定；所选章节的文字会发给你配置的模型服务商。",
        )}
      </p>
    </div>
  );
}
