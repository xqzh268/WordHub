import {
  AlertTriangle,
  ArrowUp,
  AtSign,
  FileText,
  Image as ImageIcon,
  Loader2,
  Paperclip,
  Square,
  X,
} from "lucide-react";
import { AnimatePresence, motion } from "motion/react";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import {
  type AgentMeta,
  agentName,
  agentRole,
  listedAgents,
  routeMessage,
} from "../lib/agents";
import { formatAttachmentSize } from "../lib/attachments";
import { useWorkbench } from "../state/store";
import { AgentDot } from "./AgentDot";
import { t, tm } from "../../i18n";

/** 光标前最后一个未完成的 @token（位于开头或空白之后）。 */
function activeMention(
  text: string,
  caret: number,
): { start: number; query: string } | null {
  const before = text.slice(0, caret);
  const match = /(?:^|\s)@([^\s@]*)$/.exec(before);
  if (!match) return null;
  return { start: caret - match[1]!.length - 1, query: match[1]! };
}

export function Composer() {
  const text = useWorkbench((s) => s.composer);
  const customAgents = useWorkbench((s) => s.customAgents);
  const projectKind = useWorkbench((s) => s.project.kind);
  const setText = useWorkbench((s) => s.setComposer);
  const send = useWorkbench((s) => s.send);
  const abort = useWorkbench((s) => s.abort);
  const running = useWorkbench((s) => s.activeRunId !== null);
  const historyPending = useWorkbench((s) =>
    Boolean(
      s.sessions.find((entry) => entry.id === s.activeSessionId)?.history,
    ),
  );
  const attachments = useWorkbench((s) => s.composerAttachments);
  const uploading = useWorkbench((s) => s.composerUploading);
  const error = useWorkbench((s) => s.composerError);
  const addAttachments = useWorkbench((s) => s.addComposerAttachments);
  const removeAttachment = useWorkbench((s) => s.removeComposerAttachment);
  const clearError = useWorkbench((s) => s.clearComposerError);
  const agentModelKeys = useWorkbench((s) => s.agentModelKeys);
  const agentReasoning = useWorkbench((s) => s.agentReasoning);
  const modelImageSupport = useWorkbench((s) => s.modelImageSupport);
  const field = useRef<HTMLTextAreaElement>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const [caret, setCaret] = useState(0);
  const [index, setIndex] = useState(0);
  const [dismissed, setDismissed] = useState(false);
  const [dragActive, setDragActive] = useState(false);

  const mention = useMemo(
    () => (dismissed ? null : activeMention(text, caret)),
    [text, caret, dismissed],
  );
  const candidates = useMemo<AgentMeta[]>(
    () =>
      mention
        ? listedAgents().filter((agent) =>
            [agent.name, agentName(agent)].some((name) =>
              name.toLowerCase().startsWith(mention.query.toLowerCase()),
            ),
          )
        : [],
    [mention, customAgents, projectKind],
  );
  const target = routeMessage(text).agent;
  const targetName = agentName(target);
  const modelKey = agentModelKeys[target.id];
  const supportsImages = modelKey ? modelImageSupport[modelKey] : undefined;
  const hasImage = attachments.some((item) => item.kind === "image");
  const visionWarning = supportsImages === false && hasImage;
  const canSend =
    (text.trim().length > 0 || attachments.length > 0) &&
    !running &&
    !historyPending &&
    !uploading;

  useLayoutEffect(() => {
    const node = field.current;
    if (!node) return;
    node.style.height = "auto";
    node.style.height = `${Math.min(node.scrollHeight, 168)}px`;
  }, [text]);

  useEffect(() => setIndex(0), [mention?.query]);

  // 外部写入（点击 Agent / 起手式）后，把焦点交回输入框并将光标放到末尾。
  const lastExternal = useRef(text);
  useEffect(() => {
    if (
      text !== lastExternal.current &&
      document.activeElement !== field.current &&
      text
    ) {
      field.current?.focus();
      field.current?.setSelectionRange(text.length, text.length);
      setCaret(text.length);
    }
    lastExternal.current = text;
  }, [text]);

  const chooseFiles = (files: FileList | File[] | null) => {
    if (!files || files.length === 0) return;
    void addAttachments(files);
  };

  const pick = (agent: AgentMeta) => {
    if (!mention) return;
    const name = agentName(agent);
    const next = `${text.slice(0, mention.start)}@${name} ${text.slice(caret)}`;
    const position = mention.start + name.length + 2;
    setText(next);
    setDismissed(false);
    requestAnimationFrame(() => {
      field.current?.focus();
      field.current?.setSelectionRange(position, position);
      setCaret(position);
    });
  };

  const onKeyDown = (event: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.nativeEvent.isComposing) return;
    if (candidates.length > 0) {
      if (event.key === "ArrowDown") {
        event.preventDefault();
        setIndex((value) => (value + 1) % candidates.length);
        return;
      }
      if (event.key === "ArrowUp") {
        event.preventDefault();
        setIndex(
          (value) => (value - 1 + candidates.length) % candidates.length,
        );
        return;
      }
      if (event.key === "Enter" || event.key === "Tab") {
        event.preventDefault();
        pick(candidates[index]!);
        return;
      }
      if (event.key === "Escape") {
        event.preventDefault();
        setDismissed(true);
        return;
      }
    }
    if (event.key === "Enter" && !event.shiftKey) {
      event.preventDefault();
      if (canSend) void send(text);
    }
  };

  const hasDraggedFiles = (event: React.DragEvent) =>
    Array.from(event.dataTransfer.types).includes("Files");

  return (
    <div
      className="composer-wrap"
      role="group"
      aria-label={t("消息输入与附件拖放区")}
      onDragEnter={(event) => {
        if (!hasDraggedFiles(event)) return;
        event.preventDefault();
        setDragActive(true);
      }}
      onDragOver={(event) => {
        if (!hasDraggedFiles(event)) return;
        event.preventDefault();
        event.dataTransfer.dropEffect = "copy";
        setDragActive(true);
      }}
      onDragLeave={(event) => {
        const next = event.relatedTarget as Node | null;
        if (!next || !event.currentTarget.contains(next)) setDragActive(false);
      }}
      onDrop={(event) => {
        if (!hasDraggedFiles(event)) return;
        event.preventDefault();
        setDragActive(false);
        chooseFiles(event.dataTransfer.files);
      }}
    >
      <div className={`composer${dragActive ? " is-dragging" : ""}`}>
        <AnimatePresence>
          {candidates.length > 0 && (
            <motion.ul
              className="mention-pop"
              role="listbox"
              aria-label={t("选择 Agent")}
              initial={{ opacity: 0, y: 6, scale: 0.98 }}
              animate={{ opacity: 1, y: 0, scale: 1 }}
              exit={{ opacity: 0, y: 4, scale: 0.98 }}
              transition={{ duration: 0.14, ease: [0.22, 1, 0.36, 1] }}
            >
              {candidates.map((agent, i) => (
                <li key={agent.id} role="option" aria-selected={i === index}>
                  <button
                    className={i === index ? "active" : ""}
                    onMouseEnter={() => setIndex(i)}
                    onMouseDown={(event) => {
                      event.preventDefault();
                      pick(agent);
                    }}
                  >
                    <AgentDot color={agent.color} />
                    <span>{agentName(agent)}</span>
                    <span className="mention-role">{agentRole(agent)}</span>
                  </button>
                </li>
              ))}
            </motion.ul>
          )}
        </AnimatePresence>

        {(attachments.length > 0 || uploading) && (
          <div
            className="composer-attachments"
            data-testid="composer-attachments"
          >
            {attachments.map((attachment) => (
              <div
                key={attachment.id}
                className={`composer-attachment${attachment.kind === "image" ? " is-image" : ""}`}
                data-testid="composer-attachment"
              >
                {attachment.kind === "image" && attachment.dataUrl ? (
                  <img src={attachment.dataUrl} alt={attachment.name} />
                ) : (
                  <span className="composer-attachment-icon">
                    {attachment.kind === "image" ? (
                      <ImageIcon size={17} strokeWidth={1.5} />
                    ) : (
                      <FileText size={17} strokeWidth={1.5} />
                    )}
                  </span>
                )}
                <span className="composer-attachment-meta">
                  <span
                    className="composer-attachment-name"
                    title={attachment.name}
                  >
                    {attachment.name}
                  </span>
                  <small>{formatAttachmentSize(attachment.size)}</small>
                </span>
                <button
                  type="button"
                  className="composer-attachment-remove"
                  aria-label={t("移除附件 {name}", { name: attachment.name })}
                  title={t("移除附件")}
                  onClick={() => void removeAttachment(attachment.id)}
                >
                  <X size={12} strokeWidth={1.8} />
                </button>
              </div>
            ))}
            {uploading && (
              <span
                className="composer-attachment-uploading"
                role="status"
                data-testid="composer-uploading"
              >
                <Loader2 size={14} className="spin" /> {t("正在添加附件…")}
              </span>
            )}
          </div>
        )}

        <textarea
          ref={field}
          value={text}
          rows={1}
          data-testid="composer-input"
          placeholder={
            attachments.length > 0 && !text
              ? t("为附件补充说明（可选），直接按 Enter 发送")
              : projectKind === "academic"
                ? t("告诉纲领研究主题或章节目标，或用 @ 指名某个 Agent")
                : t("告诉纲领你想写什么，或用 @ 指名某个 Agent")
          }
          aria-label={t("给 Agent 的消息")}
          onChange={(event) => {
            setText(event.target.value);
            setCaret(event.target.selectionStart);
            setDismissed(false);
          }}
          onSelect={(event) => setCaret(event.currentTarget.selectionStart)}
          onKeyDown={onKeyDown}
          onPaste={(event) => {
            const files = event.clipboardData?.files;
            if (!files || files.length === 0) return;
            event.preventDefault();
            chooseFiles(files);
          }}
        />

        {visionWarning && (
          <p
            className="composer-warning"
            role="status"
            data-testid="vision-warning"
          >
            <AlertTriangle size={13} strokeWidth={1.7} aria-hidden="true" />
            <span>
              {t(
                "「{name}」当前使用的模型不支持图片输入，图片不会作为视觉内容传给模型；可在设置中换用支持图片的模型。",
                { name: targetName },
              )}
            </span>
          </p>
        )}
        {error && (
          <p
            className="composer-error"
            role="alert"
            data-testid="attachment-error"
          >
            <AlertTriangle size={13} strokeWidth={1.7} aria-hidden="true" />
            <span>{tm(error)}</span>
            <button
              type="button"
              aria-label={t("关闭提示")}
              onClick={clearError}
            >
              <X size={12} strokeWidth={1.8} />
            </button>
          </p>
        )}

        <div className="composer-bar">
          <button
            className="icon-btn sm tip"
            data-tip={t("添加图片或文件")}
            aria-label={t("添加图片或文件")}
            data-testid="attach"
            disabled={uploading}
            onClick={() => fileInput.current?.click()}
          >
            <Paperclip size={16} strokeWidth={1.5} />
          </button>
          <input
            ref={fileInput}
            type="file"
            multiple
            hidden
            data-testid="attachment-input"
            onChange={(event) => {
              chooseFiles(event.currentTarget.files);
              event.currentTarget.value = "";
            }}
          />
          <button
            className="icon-btn sm tip"
            data-tip={t("提及 Agent")}
            aria-label={t("提及 Agent")}
            onClick={() => {
              setText(`${text}${text && !/\s$/.test(text) ? " " : ""}@`);
              field.current?.focus();
            }}
          >
            <AtSign size={16} strokeWidth={1.5} />
          </button>
          <span
            className="model-chip"
            data-testid="composer-model"
            title={
              modelKey
                ? t("{name} 使用的模型与思考强度：{model}", {
                    name: targetName,
                    model: modelKey,
                  })
                : t("{name} 使用的模型与思考强度", { name: targetName })
            }
          >
            {t("{name} · {model} · 思考 {level}", {
              name: targetName,
              model: (modelKey
                ? modelKey.slice(modelKey.indexOf("/") + 1)
                : target.model
              ).replace(/^deepseek-/u, "DeepSeek "),
              level: agentReasoning[target.id] ?? target.reasoning,
            })}
          </span>
          <span className="composer-spacer" />
          {running ? (
            <button
              className="send-btn stop"
              onClick={() => void abort()}
              aria-label={t("停止")}
              data-testid="stop"
            >
              <Square size={13} strokeWidth={0} fill="currentColor" />
            </button>
          ) : (
            <button
              className="send-btn"
              disabled={!canSend}
              onClick={() => {
                if (canSend) void send(text);
              }}
              aria-label={t("发送")}
              data-testid="send"
            >
              <ArrowUp size={16} strokeWidth={2} />
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
