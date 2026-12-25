import { motion } from "motion/react";
import {
  BookOpenText,
  ChevronLeft,
  ChevronRight,
  CircleAlert,
  ListTree,
  Quote,
  Undo2,
} from "lucide-react";
import { type CSSProperties, useEffect, useRef, useState } from "react";
import { EditorContent, useEditor } from "@tiptap/react";
import StarterKit from "@tiptap/starter-kit";
import { agentById } from "../lib/agents";
import { textLang } from "../lib/lang";
import { inlineMarkdown } from "./chat/MarkdownMessage";
import { ExportPanel } from "./ExportPanel";
import { neighborChapter, UNNUMBERED } from "../state/chapters";
import {
  FACT_KIND_LABELS,
  graphTimeline,
  type NovelFact,
} from "@wordhub/contracts";
import { DEFAULT_MANUSCRIPT_DIR, documentPathLabel } from "@wordhub/academic";
import { CHAPTER_DIRECTORY, chapterPathLabel } from "@wordhub/novel";
import { useWorkbench } from "../state/store";
import type { PaperTab } from "../state/types";
import {
  htmlToMarkdown,
  isLosslessMarkdown,
  markdownToHtml,
} from "../state/markdown";
import { chapterText, m, t, tm } from "../../i18n";
import { rich } from "../../i18n/rich";
import { countWords } from "@wordhub/novel";
import { formatUpdated, formatWords } from "../../i18n/format";
import { finalizeCommand } from "../lib/commands";

const TABS: { id: PaperTab; label: string }[] = [
  { id: "paper", label: m("纸面") },
  { id: "outline", label: m("大纲") },
  { id: "facts", label: m("事实") },
];

/** 认不出章号时是界面拼的“当前章节”。 */
const paperNo = ({ no }: { no: string }): string =>
  no === UNNUMBERED ? t(no) : chapterText(no);

export function PaperPane() {
  const tab = useWorkbench((s) => s.paperTab);
  const setTab = useWorkbench((s) => s.setPaperTab);
  const paper = useWorkbench((s) => s.paper);
  const linked = useWorkbench((s) => Boolean(s.project.folder));
  const academic = useWorkbench((s) => s.project.kind === "academic");
  const manuscriptDir = useWorkbench(
    (s) => s.academicConfig?.manuscriptDir ?? DEFAULT_MANUSCRIPT_DIR,
  );
  const documentDir = academic ? manuscriptDir : CHAPTER_DIRECTORY;
  const demo = useWorkbench((s) => s.demo);
  const chapters = useWorkbench((s) => s.chapters);
  const activeChapter = useWorkbench((s) => s.activeChapter);
  const selectChapter = useWorkbench((s) => s.selectChapter);
  const proposedCount = useWorkbench(
    (s) => s.facts.filter((fact) => fact.status === "proposed").length,
  );
  const finalized = useWorkbench((s) => s.finalized);
  const busy = useWorkbench((s) => s.activeRunId !== null);
  const editingPaper = useWorkbench((s) => s.paperEditing);
  const send = useWorkbench((s) => s.send);
  const isFinalized = activeChapter ? finalized.includes(activeChapter) : false;
  const prev = neighborChapter(chapters, activeChapter, -1);
  const next = neighborChapter(chapters, activeChapter, 1);
  const words = paper
    ? paper.paragraphs.reduce((sum, p) => sum + countWords(p.text), 0)
    : 0;

  return (
    <section className="paper-pane" aria-label={t("文档工作台")}>
      <header className="paper-bar">
        <div className="seg" role="tablist" aria-label={t("工作台视图")}>
          {TABS.map((item) => (
            <button
              key={item.id}
              role="tab"
              aria-selected={tab === item.id}
              className={tab === item.id ? "active" : ""}
              onClick={() => setTab(item.id)}
            >
              {tab === item.id && (
                <motion.span
                  layoutId="paper-tab"
                  className="seg-pill"
                  transition={{ type: "spring", stiffness: 420, damping: 36 }}
                />
              )}
              <span>{t(item.label)}</span>
              {item.id === "facts" && proposedCount > 0 && (
                <span className="tab-badge" data-testid="facts-badge">
                  {proposedCount}
                </span>
              )}
            </button>
          ))}
        </div>
        <div className="paper-meta">
          {paper ? (
            <>
              <span>{formatWords(words)}</span>
              <span aria-hidden="true">·</span>
              <span>
                {demo
                  ? t("示例稿")
                  : paper.mtimeMs !== undefined
                    ? formatUpdated(paper.mtimeMs)
                    : t("已保存")}
              </span>
            </>
          ) : (
            <span>{academic ? t("尚无文稿") : t("尚无章节")}</span>
          )}
        </div>
      </header>

      {chapters.length > 0 && tab === "paper" && (
        <nav className="chapter-nav" aria-label={t("章节")}>
          <button
            type="button"
            className="icon-btn"
            aria-label={t("上一章")}
            disabled={!prev || editingPaper}
            onClick={() => prev && void selectChapter(prev)}
          >
            <ChevronLeft size={15} strokeWidth={1.5} />
          </button>
          <select
            aria-label={t("选择章节")}
            data-testid="chapter-select"
            value={activeChapter ?? ""}
            disabled={editingPaper}
            onChange={(event) => void selectChapter(event.target.value)}
          >
            {chapters.map((chapter) => (
              <option key={chapter.path} value={chapter.path}>
                {chapterText(
                  chapter.name.replace(/\.(?:md|markdown|txt)$/iu, ""),
                )}
              </option>
            ))}
          </select>
          <button
            type="button"
            className="icon-btn"
            aria-label={t("下一章")}
            disabled={!next || editingPaper}
            onClick={() => next && void selectChapter(next)}
          >
            <ChevronRight size={15} strokeWidth={1.5} />
          </button>
          <button
            type="button"
            className="btn finalize-btn"
            data-testid="finalize"
            disabled={busy || !activeChapter || editingPaper}
            title={
              academic
                ? t("记录员会整理术语、核心结论与章节摘要")
                : t("史官会抽取待确认的事实并写章节摘要")
            }
            onClick={() =>
              activeChapter && void send(finalizeCommand(activeChapter))
            }
          >
            {isFinalized ? t("重新定稿") : t("定稿")}
          </button>
          <ExportPanel activeChapter={activeChapter} disabled={editingPaper} />
        </nav>
      )}

      <div className="paper-stage selectable">
        {tab === "paper" &&
          (paper ? (
            <article
              className="sheet"
              data-testid="paper-sheet"
              lang={textLang(paper.source ?? "")}
            >
              <header className="chapter">
                {paper.title === paper.no ? (
                  <h2 className="chapter-no">{paperNo(paper)}</h2>
                ) : (
                  <>
                    <span className="chapter-no">{paperNo(paper)}</span>
                    <h2>{paper.title}</h2>
                  </>
                )}
              </header>
              <EditableSheet
                key={paper.path ?? "demo"}
                paper={paper}
                busy={busy}
                activeChapter={activeChapter}
                sessionId={useWorkbench.getState().activeSessionId}
                onSaved={() =>
                  void useWorkbench
                    .getState()
                    .syncChapters(activeChapter ?? undefined)
                }
              />
            </article>
          ) : (
            <Soft
              testId="paper-sheet"
              icon={<Quote size={26} strokeWidth={1.25} />}
              title={
                !linked
                  ? t("开始写作")
                  : academic
                    ? t("等待第一篇文稿")
                    : t("等待第一章")
              }
              text={
                linked
                  ? rich(
                      academic
                        ? m(
                            "与 Agent 协作起草文稿，或将 Markdown 文件放入 <1>{dir}/</1>。",
                          )
                        : m(
                            "与 Agent 协作写下开篇，或将已有章节放入 <1>{dir}/</1>。",
                          ),
                      [(dir) => <code>{dir}</code>],
                      { dir: documentDir },
                    )
                  : t("点击左侧“新建项目”，选择写作类型和文件夹。")
              }
            />
          ))}

        {tab === "outline" && (
          <Soft
            icon={<ListTree size={26} strokeWidth={1.25} />}
            title={t("大纲尚未建立")}
            text={
              academic
                ? t("纲领完成规划后，章节大纲、研究主线与术语词典会列在这里。")
                : t("纲领完成问询后，章节大纲、悬念线与设定词典会列在这里。")
            }
          />
        )}
        {tab === "facts" && <FactsPanel />}
      </div>
    </section>
  );
}

function EditableSheet({
  paper,
  busy,
  activeChapter,
  sessionId,
  onSaved,
}: {
  paper: NonNullable<ReturnType<typeof useWorkbench.getState>["paper"]>;
  busy: boolean;
  activeChapter: string | null;
  sessionId: string;
  onSaved: () => void;
}) {
  const [editing, setEditingState] = useState(false);
  const setPaperEditing = useWorkbench((s) => s.setPaperEditing);
  const setEditing = (value: boolean) => {
    setEditingState(value);
    setPaperEditing(value);
  };
  // 离开纸面或切走时清掉“编辑中”标记，免得章节导航一直被锁
  useEffect(() => () => useWorkbench.getState().setPaperEditing(false), []);
  const lossless = isLosslessMarkdown(paper.source ?? "");
  const [status, setStatus] = useState<
    "saved" | "dirty" | "saving" | "conflict" | "error"
  >("saved");
  const [conflict, setConflict] = useState<{
    latest: string;
    latestHash: string;
  } | null>(null);
  const [showDiff, setShowDiff] = useState(false);
  const [revisions, setRevisions] = useState(0);
  // 编辑器当前内容与“已落盘/刚载入”的内容一致时不算有修改；
  // 载入内容、切换可编辑状态都会触发 update，不能据此判定为待保存。
  const syncedMarkdown = useRef<string | null>(null);
  const editor = useEditor({
    extensions: [
      StarterKit.configure({
        codeBlock: false,
        bulletList: false,
        orderedList: false,
      }),
    ],
    content: markdownToHtml(
      paper.source ?? paper.paragraphs.map((p) => p.text).join("\n\n"),
    ),
    editable: false,
    editorProps: {
      attributes: (state) => {
        const lang = textLang(state.doc.textContent);
        return { class: "paper-editor-content", ...(lang ? { lang } : {}) };
      },
    },
    onUpdate: ({ editor: current }) => {
      const markdown = htmlToMarkdown(current.getHTML());
      setStatus((previous) =>
        previous === "conflict" || previous === "saving"
          ? previous
          : markdown === syncedMarkdown.current
            ? "saved"
            : "dirty",
      );
    },
  });
  const baselineHash = useRef(paper.contentHash);

  useEffect(() => {
    if (!editing) baselineHash.current = paper.contentHash;
  }, [editing, paper.contentHash]);

  useEffect(() => {
    if (!editor) return;
    editor.setEditable(editing && !busy);
    if (!editing) {
      editor.commands.setContent(markdownToHtml(paper.source ?? ""), {
        emitUpdate: false,
      });
      syncedMarkdown.current = htmlToMarkdown(
        markdownToHtml(paper.source ?? ""),
      );
      setStatus("saved");
    }
  }, [editor, editing, busy, paper.source]);

  useEffect(() => {
    const projectId = useWorkbench.getState().project.id;
    if (!activeChapter || !projectId || !window.wordhub) return;
    void window.wordhub
      .invoke("chapter.revisions", {
        projectId,
        path: activeChapter,
      })
      .then((result) => setRevisions(result.revisions.length))
      .catch(() => undefined);
  }, [activeChapter]);

  useEffect(() => {
    if (!editing) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") void finishRef.current();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [editing]);

  useEffect(() => {
    if (!editor || !editing || busy || status !== "dirty" || !activeChapter)
      return;
    const timer = window.setTimeout(() => void save(), 1200);
    return () => window.clearTimeout(timer);
  }, [editor, editing, busy, status, activeChapter]);

  const inflightSave = useRef<Promise<boolean> | null>(null);
  /** 同一时刻只关心最近一次保存；退出编辑要等它结束。 */
  function save(expectedHash = baselineHash.current ?? null): Promise<boolean> {
    const promise: Promise<boolean> = doSave(expectedHash).finally(() => {
      if (inflightSave.current === promise) inflightSave.current = null;
    });
    inflightSave.current = promise;
    return promise;
  }
  async function doSave(expectedHash: string | null): Promise<boolean> {
    if (!editor || !activeChapter || busy) return false;
    setStatus("saving");
    try {
      const content = htmlToMarkdown(editor.getHTML());
      const writeResult = await window.wordhub.invoke("chapter.write", {
        projectId: useWorkbench.getState().project.id!,
        path: activeChapter,
        content,
        expectedHash,
        sessionId,
      });
      setStatus("saved");
      syncedMarkdown.current = content;
      baselineHash.current = writeResult.contentHash;
      setConflict(null);
      await onSaved();
      const revisionResult = await window.wordhub.invoke("chapter.revisions", {
        projectId: useWorkbench.getState().project.id!,
        path: activeChapter,
      });
      setRevisions(revisionResult.revisions.length);
      return true;
    } catch (error) {
      if (error instanceof Error && error.message.includes("外部修改")) {
        const latest = await window.wordhub.invoke("chapter.read", {
          projectId: useWorkbench.getState().project.id!,
          path: activeChapter,
        });
        setConflict({ latest: latest.content, latestHash: latest.contentHash });
        setShowDiff(false);
        setStatus("conflict");
      } else setStatus("error");
      return false;
    }
  }

  /** 退出编辑前先把未保存的修改写盘；写不进去（冲突、运行中、失败）就留在编辑状态，不丢稿。 */
  async function finishEditing() {
    // 点“完成”时保存可能正在进行：等它结束，失败（冲突、运行中、出错）就留在编辑状态
    if (inflightSave.current && !(await inflightSave.current)) return;
    if (!inflightSave.current && status === "conflict") return;
    // 以内容是否与已落盘一致为准，而不是 UI 状态（状态更新是异步的）
    if (editor && htmlToMarkdown(editor.getHTML()) !== syncedMarkdown.current)
      if (!(await save())) return;
    setEditing(false);
    setStatus("saved");
  }
  const finishRef = useRef(finishEditing);
  finishRef.current = finishEditing;

  async function loadLatest() {
    if (!activeChapter) return;
    const latest = conflict
      ? conflict.latest
      : (
          await window.wordhub.invoke("chapter.read", {
            projectId: useWorkbench.getState().project.id!,
            path: activeChapter,
          })
        ).content;
    editor?.commands.setContent(markdownToHtml(latest), { emitUpdate: false });
    syncedMarkdown.current = htmlToMarkdown(markdownToHtml(latest));
    if (conflict) baselineHash.current = conflict.latestHash;
    setConflict(null);
    setStatus("saved");
  }

  async function keepMine() {
    if (!conflict) return;
    await save(conflict.latestHash);
  }

  async function undo() {
    if (!activeChapter || !window.wordhub) return;
    try {
      await window.wordhub.invoke("chapter.undo", {
        projectId: useWorkbench.getState().project.id!,
        path: activeChapter,
        sessionId,
      });
      await onSaved();
      setStatus("saved");
    } catch {
      setStatus("error");
    }
  }

  return (
    <>
      <div className="paper-edit-toolbar">
        {!editing ? (
          <button
            type="button"
            className="btn btn-accent"
            disabled={busy || !lossless}
            title={
              lossless
                ? t("直接在纸面上修改，自动保存")
                : t(
                    "本章含编辑器会改写的写法（如 __粗体__、多行引用），为避免改动原文，请在外部编辑器修改",
                  )
            }
            onClick={() => setEditing(true)}
            data-testid="edit-paper"
          >
            {t("编辑")}
          </button>
        ) : (
          <button
            type="button"
            className="btn btn-accent"
            onClick={() => void finishEditing()}
            data-testid="finish-edit"
          >
            {t("完成")}
          </button>
        )}
        <button
          type="button"
          className="btn"
          disabled={busy || editing || revisions < 2}
          onClick={() => void undo()}
          title={t("以新 revision 撤销到上一版本")}
        >
          <Undo2 size={14} strokeWidth={1.5} />
          {t("撤销")}
        </button>
        <span className={`save-state save-${status}`} role="status">
          {busy
            ? useWorkbench.getState().project.kind === "academic"
              ? t("纲领/调研/写手/编辑/评审/记录员正在写入，本文稿暂时只读")
              : t("纲领/写手/编辑/评审/史官正在写入，本章暂时只读")
            : status === "saving"
              ? t("保存中…")
              : status === "dirty"
                ? t("待保存")
                : status === "conflict"
                  ? t("检测到冲突")
                  : status === "error"
                    ? t("保存失败")
                    : t("已保存")}
        </span>
      </div>
      {conflict && (
        <div
          className="paper-conflict"
          role="alert"
          data-testid="paper-conflict"
        >
          <strong>{t("磁盘上的章节已被外部或 Agent 修改。")}</strong>
          <span>{t("你的内容仍保留在编辑器中，请选择处理方式。")}</span>
          <div>
            <button
              type="button"
              className="btn btn-primary"
              onClick={() => void keepMine()}
            >
              {t("保留我的版本")}
            </button>
            <button
              type="button"
              className="btn"
              onClick={() => void loadLatest()}
            >
              {t("载入新版本")}
            </button>
            <button
              type="button"
              className="btn"
              onClick={() => setShowDiff(true)}
            >
              {t("查看差异")}
            </button>
          </div>
          {showDiff && (
            <pre>
              {t("--- 磁盘版本\n{latest}\n--- 你的版本\n{mine}", {
                latest: conflict.latest,
                mine: editor ? htmlToMarkdown(editor.getHTML()) : "",
              })}
            </pre>
          )}
        </div>
      )}
      {editing ? (
        <EditorContent editor={editor} className="prose" />
      ) : (
        <div className="prose" data-testid="paper-reading">
          {paper.paragraphs.map((p) => (
            <p
              key={p.id}
              lang={textLang(p.text)}
              className={`${p.author ? "revised" : ""} ${p.flag ? "flagged" : ""}`}
              style={
                p.author
                  ? ({
                      "--author": agentById(p.author).color,
                    } as CSSProperties)
                  : undefined
              }
              data-author={p.author}
            >
              {/* 标记放在段首：放在段尾会让两端对齐拉开最后一行 */}
              {p.flag && (
                <span
                  className="margin-pin tip"
                  data-tip={t("评审提出了未决质询")}
                  aria-label={t("评审质询")}
                >
                  <CircleAlert
                    size={15}
                    strokeWidth={1.75}
                    aria-hidden="true"
                  />
                </span>
              )}
              {inlineMarkdown(p.text, p.id)}
            </p>
          ))}
        </div>
      )}
    </>
  );
}

const STATUS_LABELS = {
  confirmed: m("已确认"),
  rejected: m("已驳回"),
};

function FactsPanel() {
  const facts = useWorkbench((s) => s.facts);
  const summaries = useWorkbench((s) => s.summaries);
  const decide = useWorkbench((s) => s.decideFacts);
  const academic = useWorkbench((s) => s.project.kind === "academic");
  const manuscriptDir = useWorkbench(
    (s) => s.academicConfig?.manuscriptDir ?? DEFAULT_MANUSCRIPT_DIR,
  );
  const [onlyPending, setOnlyPending] = useState(false);
  const visible = facts.filter(
    (fact) => !onlyPending || fact.status === "proposed",
  );
  const pendingIds = (list: NovelFact[]) =>
    list.filter((fact) => fact.status === "proposed").map((fact) => fact.id);
  const pending = pendingIds(facts);
  if (facts.length === 0 && summaries.length === 0)
    return (
      <Soft
        icon={<BookOpenText size={26} strokeWidth={1.25} />}
        title={t("还没有事实")}
        text={
          academic
            ? t(
                "文稿定稿时，记录员会把关键术语、核心结论与待核查问题整理成待确认的候选事实，由你确认或驳回。",
              )
            : t(
                "章节定稿时，史官会把人物状态、新名词与伏笔整理成待确认的候选事实，由你确认或驳回。",
              )
        }
      />
    );
  // graphTimeline 不收只剩已驳回事实的章节，这里按待确认处理，只借它的章序
  const chapters = graphTimeline(
    visible.map((fact) => ({ ...fact, status: "proposed" as const })),
    onlyPending ? [] : summaries,
  ).map((entry) => entry.chapter);
  return (
    <div className="facts-panel" data-testid="facts-panel">
      <div className="facts-toolbar">
        <label>
          <input
            type="checkbox"
            checked={onlyPending}
            onChange={(event) => setOnlyPending(event.target.checked)}
          />
          {t("只看待确认")}
        </label>
        {pending.length > 0 && (
          <button
            type="button"
            className="btn btn-primary"
            data-testid="facts-confirm-all"
            onClick={() => void decide(pending, "confirm")}
          >
            {t("确认全部待确认（{n}）", { n: pending.length })}
          </button>
        )}
        <span className="facts-hint">
          {t("只有“已确认”的事实会作为评审的硬校验依据。")}
        </span>
      </div>
      {chapters.map((chapter) => {
        const summary = summaries.find((item) => item.chapter === chapter);
        const list = visible.filter((fact) => fact.chapter === chapter);
        const undecided = pendingIds(list);
        return (
          <section key={chapter} className="facts-chapter">
            <header>
              <h3>
                {chapterText(
                  academic
                    ? documentPathLabel(chapter, manuscriptDir)
                    : chapterPathLabel(chapter),
                )}
              </h3>
              {undecided.length > 0 && (
                <button
                  type="button"
                  className="btn"
                  data-testid="facts-confirm-chapter"
                  onClick={() => void decide(undecided, "confirm")}
                >
                  {t("确认本章全部")}
                </button>
              )}
            </header>
            {summary && !onlyPending && (
              <p className="facts-summary">{summary.text}</p>
            )}
            <ul>
              {list.map((fact) => (
                <FactRow key={fact.id} fact={fact} decide={decide} />
              ))}
            </ul>
          </section>
        );
      })}
    </div>
  );
}

/** 平时一行：主语与陈述；点开看类别、原文引文与说明。 */
function FactRow({
  fact,
  decide,
}: {
  fact: NovelFact;
  decide: ReturnType<typeof useWorkbench.getState>["decideFacts"];
}) {
  return (
    <li className={`fact fact-${fact.status}`} data-testid="fact">
      <details>
        <summary>
          <ChevronRight size={13} strokeWidth={1.6} aria-hidden="true" />
          <span className="fact-line">
            <strong>
              {fact.kind === "relation"
                ? `${fact.subject} → ${fact.object}`
                : fact.subject}
            </strong>
            {fact.statement}
          </span>
        </summary>
        <div className="fact-more">
          <span>
            {tm(FACT_KIND_LABELS[fact.kind])}
            {fact.kind === "relation" && ` · ${fact.relation}`}
          </span>
          <q className="fact-quote">{fact.quote}</q>
          {fact.note && <span>{fact.note}</span>}
        </div>
      </details>
      <div className="fact-actions">
        {fact.status !== "confirmed" && (
          <button
            type="button"
            className="btn"
            onClick={() => void decide([fact.id], "confirm")}
          >
            {t("确认")}
          </button>
        )}
        {fact.status !== "rejected" && (
          <button
            type="button"
            className="btn"
            onClick={() => void decide([fact.id], "reject")}
          >
            {t("驳回")}
          </button>
        )}
        {fact.status !== "proposed" && (
          <span className="fact-status">{t(STATUS_LABELS[fact.status])}</span>
        )}
      </div>
    </li>
  );
}

function Soft({
  icon,
  title,
  text,
  testId,
}: {
  icon: React.ReactNode;
  title: string;
  text: React.ReactNode;
  testId?: string;
}) {
  return (
    <div className="soft-empty" data-testid={testId}>
      {icon}
      <h2>{title}</h2>
      <p>{text}</p>
    </div>
  );
}
