import { Feather } from "lucide-react";
import { AnimatePresence, motion } from "motion/react";
import { memo, useEffect, useRef } from "react";
import { useWorkbench } from "../state/store";
import type { ChatItem } from "../state/types";
import { Entry } from "./chat/Entry";
import { SessionSummary } from "./chat/SessionSummary";
import { Composer } from "./Composer";

const enter = {
  initial: { opacity: 0, y: 8 },
  animate: { opacity: 1, y: 0 },
  transition: { duration: 0.22, ease: [0.32, 0.72, 0, 1] as const },
};

/**
 * 思考与正文每来一小段就更新一次列表。只重新渲染内容变了的那条，否则长会话里界面会越落越远。
 * agents 只用来在自建 Agent 登记后触发重新渲染。
 */
const TimelineRow = memo(function TimelineRow({
  item,
}: {
  item: ChatItem;
  agents: unknown;
}) {
  return (
    <motion.li className={`entry entry-${item.kind}`} {...enter}>
      <Entry item={item} />
    </motion.li>
  );
});

export function ChatPane() {
  // 自建 Agent 登记后重新渲染，历史消息里的名字和头像才能对上
  const customAgents = useWorkbench((s) => s.customAgents);
  const session = useWorkbench((s) =>
    s.sessions.find((x) => x.id === s.activeSessionId),
  );
  const items = session?.items ?? [];
  const selectSession = useWorkbench((s) => s.selectSession);
  const scroller = useRef<HTMLDivElement>(null);
  const stick = useRef(true);
  const last = items[items.length - 1];
  const signal = `${items.length}:${last?.kind === "agent" ? last.text.length + last.tools.length : 0}`;
  const send = useWorkbench((s) => s.send);
  const project = useWorkbench((s) => s.project);
  const activeRunId = useWorkbench((s) => s.activeRunId);
  const usage = items.reduce(
    (sum, item) =>
      item.kind === "agent" && item.usage
        ? {
            input: sum.input + item.usage.input,
            output: sum.output + item.usage.output,
            cost: sum.cost + (item.usage.cost ?? 0),
          }
        : sum,
    { input: 0, output: 0, cost: 0 },
  );

  useEffect(() => {
    const node = scroller.current;
    if (node && stick.current)
      node.scrollTo({ top: node.scrollHeight, behavior: "smooth" });
  }, [signal, session?.id]);

  return (
    <section className="chat grain" aria-label="Agent 群聊">
      <SessionSummary />
      <div
        className="chat-scroll selectable"
        ref={scroller}
        data-testid="chat-scroll"
        onScroll={(event) => {
          const node = event.currentTarget;
          stick.current =
            node.scrollHeight - node.scrollTop - node.clientHeight < 80;
        }}
      >
        {session?.history ? (
          <div className="session-loading" role="status">
            {session.history.status === "failed" ? (
              <>
                未能加载本会话的历史记录
                <button
                  type="button"
                  onClick={() => void selectSession(session.id)}
                >
                  重新加载
                </button>
              </>
            ) : (
              "正在加载会话…"
            )}
          </div>
        ) : items.length === 0 ? (
          <EmptyChat />
        ) : (
          <ol className="timeline">
            <AnimatePresence initial={false}>
              {items.map((item) => (
                <TimelineRow key={item.id} item={item} agents={customAgents} />
              ))}
            </AnimatePresence>
          </ol>
        )}
      </div>
      {usage.input + usage.output > 0 && (
        <div className="usage-summary" data-testid="session-usage">
          本会话用量：输入{usage.input} · 输出{usage.output} token · $
          {usage.cost.toFixed(6)}
        </div>
      )}
      {project.folder && !activeRunId && !session?.history && (
        <button
          className="review-shortcut"
          data-testid="request-review"
          onClick={() =>
            void send(
              project.kind === "academic"
                ? "请评审当前文稿的一致性与证据"
                : "请评审当前章节的一致性",
            )
          }
        >
          {project.kind === "academic" ? "请评审当前文稿" : "请评审当前章节"}
        </button>
      )}
      <Composer />
    </section>
  );
}

const NOVEL_STARTERS = [
  "写一部唐代悬疑短篇，主角是个不良人",
  "为这本书建立人物档案",
  "帮我梳理第三章的节奏",
];

const ACADEMIC_STARTERS = [
  "帮我梳理毕业论文的章节结构与研究主线",
  "起草第一章绪论：交代研究背景、问题与贡献",
  "整理发明专利的权利要求书与具体实施方式框架",
  "规划基金申请书的立项依据与研究内容",
];

function EmptyChat() {
  const setComposer = useWorkbench((s) => s.setComposer);
  const academic = useWorkbench((s) => s.project.kind === "academic");
  const starters = academic ? ACADEMIC_STARTERS : NOVEL_STARTERS;
  return (
    <div className="empty-chat" data-testid="empty-chat">
      <div className="empty-seal">
        <Feather size={26} strokeWidth={1.25} aria-hidden="true" />
      </div>
      <h2>{academic ? "从研究问题开始" : "从一个念头开始"}</h2>
      <p>
        {academic
          ? "告诉纲领论文、专利或基金的目标与资料。它会先和调研梳理结构与依据，再和写手、编辑、评审协作起草与核验。"
          : "告诉纲领你想写什么。它会先问清几件必要的事，再和写手、编辑、评审一起把故事一章章写出来。"}
      </p>
      <div className="starters">
        {starters.map((text) => (
          <button
            key={text}
            className="starter"
            onClick={() => setComposer(text)}
          >
            {text}
          </button>
        ))}
      </div>
    </div>
  );
}
