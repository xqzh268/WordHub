import {
  AlertTriangle,
  ChevronRight,
  FileText,
  Image as ImageIcon,
  Loader2,
  RotateCcw,
} from "lucide-react";
import { type ReactNode, useEffect, useState } from "react";
import {
  agentById,
  agentByName,
  agentName,
  showMentions,
} from "../../lib/agents";
import { commandLabel } from "../../lib/commands";
import { errorText } from "../../lib/errors";
import { textLang } from "../../lib/lang";
import {
  formatAttachmentSize,
  loadAttachmentPreview,
} from "../../lib/attachments";
import { useWorkbench } from "../../state/store";
import type { ChatItem, RenderableAttachment } from "../../state/types";
import { AgentName } from "../AgentDot";
import { AttachmentPreviewModal } from "./AttachmentPreview";
import { ContextPanel } from "./ContextPanel";
import { DecisionForm, useFormToggle } from "./DecisionForm";
import { decisionDraft } from "./decisionView";
import { MarkdownMessage } from "./MarkdownMessage";
import { ToolSteps } from "./ToolSteps";
import { t, tm } from "../../../i18n";
import { formatTime } from "../../../i18n/format";

type AgentItem = Extract<ChatItem, { kind: "agent" }>;

function Mentioned({ text }: { text: string }): ReactNode {
  const shown = commandLabel(text);
  const match = /^@(\S+)(\s*)/.exec(shown);
  const agent = match?.[1] ? agentByName(match[1]) : undefined;
  if (!match || !agent) return showMentions(shown);
  return (
    <>
      <span
        className="mention agent-ink"
        style={{ "--agent": agent.color } as React.CSSProperties}
      >
        @{agentName(agent)}
      </span>
      {match[2]}
      {showMentions(shown.slice(match[0].length))}
    </>
  );
}

function AttachmentImageThumb({
  attachment,
  projectId,
  onOpen,
}: {
  attachment: RenderableAttachment;
  projectId?: string;
  onOpen: () => void;
}) {
  const [src, setSrc] = useState<string | undefined>(attachment.dataUrl);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    setSrc(attachment.dataUrl);
    setFailed(false);
    if (attachment.dataUrl || !projectId || !window.wordhub) return;
    let cancelled = false;
    loadAttachmentPreview(projectId, attachment.path)
      .then((data) => {
        if (cancelled) return;
        if (data.preview === "image" && data.dataUrl) setSrc(data.dataUrl);
        else setFailed(true);
      })
      .catch(() => {
        if (!cancelled) setFailed(true);
      });
    return () => {
      cancelled = true;
    };
  }, [attachment.dataUrl, attachment.path, projectId]);

  return (
    <button
      type="button"
      className="msg-attachment-image"
      onClick={onOpen}
      title={t("预览 {name}", { name: attachment.name })}
      aria-label={t("预览图片 {name}", { name: attachment.name })}
      data-testid="user-attachment-image"
    >
      {src ? (
        <img src={src} alt={attachment.name} loading="lazy" />
      ) : (
        <span className="msg-attachment-image-fallback">
          {failed ? (
            <ImageIcon size={18} strokeWidth={1.4} />
          ) : (
            <Loader2 size={16} className="spin" />
          )}
          <span>{attachment.name}</span>
        </span>
      )}
    </button>
  );
}

function PinForm({
  text,
  runId,
  onSaved,
  onClose,
}: {
  text: string;
  runId: string;
  onSaved: (id: string) => void;
  onClose: () => void;
}) {
  const [draft] = useState(() => decisionDraft(text));
  return (
    <DecisionForm
      text={draft.text}
      note={draft.truncated ? t("原文过长，已截断。") : undefined}
      onSave={async (value, kind) =>
        onSaved(
          await useWorkbench
            .getState()
            .addDecision({ text: value, kind, source: { runId } }),
        )
      }
      onClose={onClose}
    />
  );
}

export function UserMessage({
  item,
}: {
  item: Extract<ChatItem, { kind: "user" }>;
}) {
  const projectId = useWorkbench((state) => state.project.id);
  const attachments = item.attachments ?? [];
  const [previewIndex, setPreviewIndex] = useState<number | null>(null);
  const hasText = item.text.trim().length > 0;
  const pin = useFormToggle();
  const [pinnedId, setPinnedId] = useState("");
  const imageAttachments = attachments
    .map((attachment, index) => ({ attachment, index }))
    .filter(({ attachment }) => attachment.kind === "image");
  const fileAttachments = attachments
    .map((attachment, index) => ({ attachment, index }))
    .filter(({ attachment }) => attachment.kind !== "image");

  return (
    <div className="msg">
      <strong className="sr-only">{t("你")}</strong>
      {attachments.length > 0 && (
        <div className="msg-attachments" data-testid="user-attachments">
          {imageAttachments.length > 0 && (
            <div className="msg-attachment-gallery">
              {imageAttachments.map(({ attachment, index }) => (
                <AttachmentImageThumb
                  key={attachment.id}
                  attachment={attachment}
                  projectId={projectId}
                  onOpen={() => setPreviewIndex(index)}
                />
              ))}
            </div>
          )}
          {fileAttachments.length > 0 && (
            <div className="msg-attachment-files">
              {fileAttachments.map(({ attachment, index }) => (
                <button
                  key={attachment.id}
                  type="button"
                  className="msg-attachment-file"
                  onClick={() => setPreviewIndex(index)}
                  title={t("预览 {name}", { name: attachment.name })}
                  aria-label={t("预览文件 {name}", { name: attachment.name })}
                  data-testid="user-attachment-file"
                >
                  <span className="msg-attachment-file-icon">
                    <FileText size={18} strokeWidth={1.5} />
                  </span>
                  <span className="msg-attachment-file-meta">
                    <strong>{attachment.name}</strong>
                    <small>
                      {formatAttachmentSize(attachment.size)} ·{" "}
                      {attachment.mime}
                    </small>
                  </span>
                </button>
              ))}
            </div>
          )}
        </div>
      )}
      {hasText && (
        <p className="msg-text user-text" lang={textLang(item.text)}>
          {Mentioned({ text: item.text })}
        </p>
      )}
      {pin.open && item.runId && (
        <PinForm
          text={item.text}
          runId={item.runId}
          onSaved={setPinnedId}
          onClose={() => pin.setOpen(false)}
        />
      )}
      {pinnedId && (
        <p className="msg-pinned" role="status">
          {t("已记为项目决定 {pinnedId}", { pinnedId })}
        </p>
      )}
      {previewIndex !== null && attachments.length > 0 && (
        <AttachmentPreviewModal
          projectId={projectId ?? ""}
          attachments={attachments}
          index={Math.min(previewIndex, attachments.length - 1)}
          onIndexChange={setPreviewIndex}
          onClose={() => setPreviewIndex(null)}
        />
      )}
      <footer className="msg-foot">
        {projectId && item.runId && hasText && (
          <button
            ref={pin.trigger}
            type="button"
            className="msg-pin"
            data-testid="message-pin"
            aria-expanded={pin.open}
            onClick={() => {
              setPinnedId("");
              pin.setOpen(!pin.open);
            }}
          >
            {t("记为项目决定")}
          </button>
        )}
        <time className="msg-time">{formatTime(item.at)}</time>
      </footer>
    </div>
  );
}

export function AgentMessage({ item }: { item: AgentItem }) {
  const agent = agentById(item.agentId);
  const streaming = item.status === "streaming";
  const thinking = item.status === "thinking";
  // 思考过程只在生成时自动展开；结束后折叠，用户点开后以用户的选择为准。
  const [reasoningToggle, setReasoningToggle] = useState<boolean | null>(null);
  const reasoningOpen = reasoningToggle ?? (thinking || streaming);
  const [undone, setUndone] = useState(false);
  const resumeRun = useWorkbench((s) => s.resumeRun);

  return (
    <div className="msg">
      <header className="msg-head">
        <AgentName agent={agent} />
        <time className="msg-time">{formatTime(item.at)}</time>
        {item.status === "aborted" && (
          <span className="tag">{t("已停止")}</span>
        )}
        {item.status === "interrupted" && (
          <span className="tag">{t("已中断")}</span>
        )}
        {item.status === "waiting_approval" && (
          <span className="tag">{t("等待确认")}</span>
        )}
      </header>

      {item.tools.length > 0 && <ToolSteps tools={item.tools} />}

      {thinking && item.tools.every((tool) => tool.status !== "running") && (
        <p className="thinking">{t("正在构思…")}</p>
      )}

      {item.reasoning && (
        <div className="reasoning-panel">
          <button
            className="reasoning-toggle"
            onClick={() => setReasoningToggle(!reasoningOpen)}
            aria-expanded={reasoningOpen}
          >
            <span>{t("思考过程（模型原文，可能是英文，仅本次运行显示）")}</span>
            {item.reasoningLevel && (
              <span className="tag">{item.reasoningLevel}</span>
            )}
            {item.model && (
              <span className="reasoning-model">{item.model}</span>
            )}
            <ChevronRight
              size={13}
              strokeWidth={1.5}
              className={`tool-chev ${reasoningOpen ? "open" : ""}`}
            />
          </button>
          {reasoningOpen && (
            <p className="reasoning-text" lang={textLang(item.reasoning)}>
              {item.reasoning}
            </p>
          )}
        </div>
      )}

      {(item.text || streaming) && (
        <MarkdownMessage
          className="msg-text agent-text"
          text={item.text}
          streaming={streaming}
        />
      )}
      {item.usage && (
        <p className="usage-line">
          {t("输入 {input} · 输出 {output} token", {
            input: item.usage.input,
            output: item.usage.output,
          })}
          {item.usage.cost !== undefined && ` · $${item.usage.cost.toFixed(6)}`}
        </p>
      )}

      {item.context && item.context.length > 0 && (
        <ContextPanel entries={item.context} />
      )}

      {item.edit && (
        <div className="edit-chip">
          <span>{undone ? t("已撤销") : tm(item.edit.label)}</span>
          <button onClick={() => setUndone((value) => !value)}>
            <RotateCcw size={12} strokeWidth={1.75} />
            {undone ? t("重做") : t("撤销")}
          </button>
        </div>
      )}

      {item.error && (
        <p className="msg-error" role="alert">
          <AlertTriangle size={14} strokeWidth={1.75} aria-hidden="true" />
          <span>{errorText(item.error)}</span>
        </p>
      )}
      {item.status === "interrupted" && item.runId && (
        <button
          className="btn btn-primary"
          onClick={() => void resumeRun(item.runId!)}
        >
          {t("继续运行")}
        </button>
      )}
    </div>
  );
}
