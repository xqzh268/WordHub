import { ACADEMIC_REVIEW_CHECKLIST } from "@wordhub/academic";
import { NOVEL_REVIEW_CHECKLIST } from "@wordhub/novel";
import { ChevronRight } from "lucide-react";
import { AnimatePresence, motion } from "motion/react";
import { useState } from "react";
import { agentById, agentName } from "../../lib/agents";
import { textLang } from "../../lib/lang";
import type { ChatItem } from "../../state/types";
import { AgentName } from "../AgentDot";
import { t, tm } from "../../../i18n";
import { rich } from "../../../i18n/rich";

const ALL_REVIEW_CHECKLIST = [
  ...NOVEL_REVIEW_CHECKLIST,
  ...ACADEMIC_REVIEW_CHECKLIST,
];

const BIBLE = ".wordhub/bible/";

type ThreadItem = Extract<ChatItem, { kind: "thread" }>;

export function ThreadCard({ item }: { item: ThreadItem }) {
  const [open, setOpen] = useState(false);
  const from = agentById(item.from);
  const to = agentById(item.to);
  return (
    <div className="thread">
      <button
        className="thread-head"
        onClick={() => setOpen((value) => !value)}
        aria-expanded={open}
      >
        <span className="thread-title">
          {rich(
            "<1>{from}</1> <2>质询</2> <3>{to}</3>",
            [
              () => <AgentName agent={from} />,
              (text) => <span>{text}</span>,
              () => <AgentName agent={to} />,
            ],
            { from: agentName(from), to: agentName(to) },
          )}
        </span>
        <span className="tag">
          {t("第 {round}/{max} 轮", {
            round: item.round,
            max: item.maxRounds,
          })}
        </span>
        {item.category && (
          <span className="tag">
            {tm(
              ALL_REVIEW_CHECKLIST.find(({ id }) => id === item.category)
                ?.label ?? item.category,
            )}
          </span>
        )}
        {item.severity === "blocking" && (
          <span className="tag tag-danger">{t("阻塞")}</span>
        )}
        <ChevronRight
          size={14}
          strokeWidth={1.5}
          className={`tool-chev ${open ? "open" : ""}`}
          aria-hidden="true"
        />
      </button>
      <blockquote className="thread-claim" lang={textLang(item.claim)}>
        {item.claim}
      </blockquote>
      {item.citations && item.citations.length > 0 && (
        <ul className="thread-cites" data-testid="thread-cites">
          {item.citations.map((cite) => (
            <li key={`${cite.source}:${cite.quote}`}>
              <q>{cite.quote}</q>
              <span>
                {cite.source.startsWith(BIBLE)
                  ? t("设定/{file}", { file: cite.source.slice(BIBLE.length) })
                  : cite.source}
              </span>
            </li>
          ))}
        </ul>
      )}
      <AnimatePresence initial={false}>
        {open && (
          <motion.ol
            className="thread-replies"
            initial={{ height: 0, opacity: 0 }}
            animate={{ height: "auto", opacity: 1 }}
            exit={{ height: 0, opacity: 0 }}
            transition={{ duration: 0.22, ease: [0.32, 0.72, 0, 1] }}
          >
            {item.replies.map((reply, index) => {
              const agent = agentById(reply.agentId);
              return (
                <li key={index}>
                  <AgentName agent={agent} />
                  <p lang={textLang(reply.text)}>{reply.text}</p>
                </li>
              );
            })}
          </motion.ol>
        )}
      </AnimatePresence>
    </div>
  );
}
