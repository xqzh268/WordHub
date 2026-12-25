import type { CommandPayloads } from "@wordhub/contracts";
import { type ReactNode, useEffect, useId, useRef, useState } from "react";
import { cleanIpcError } from "../../lib/errors";
import {
  CONTEXT_FORMAT_HINT,
  formatContextWindow,
  parseContextWindow,
} from "../../lib/models";
import { requestContextWindow } from "./ContextWindowField";
import { CONTEXT_SOURCE_LABELS } from "./model-draft";
import type { ContextSource, ProviderModelItem } from "./types";
import { m, t, tm } from "../../../i18n";

const focusOnOpen = (input: HTMLInputElement | null) => input?.focus();

type Draft = { text: string; source: ContextSource };

/** 已保存模型的信息行；点开上下文即可就地修改。children 为同一行的其余信息。 */
export function ModelContextEditor({
  model,
  providerId,
  disabled,
  onSave,
  children,
}: {
  model: ProviderModelItem;
  providerId: string;
  disabled: boolean;
  onSave: (
    payload: Omit<CommandPayloads["settings.setModelContext"], "provider">,
  ) => Promise<void>;
  children: ReactNode;
}) {
  const source = model.contextWindowSource ?? "user";
  const [draft, setDraft] = useState<Draft | null>(null);
  const [detecting, setDetecting] = useState(false);
  const [note, setNote] = useState<{ text: string; error?: boolean }>();
  /** 关闭或手动输入都会加一，晚到的检测结果据此丢弃。 */
  const revision = useRef(0);
  const trigger = useRef<HTMLButtonElement>(null);
  const id = useId();

  const edit = (next: Draft | null) => {
    revision.current += 1;
    setDetecting(false);
    setNote(undefined);
    setDraft(next);
  };
  const returnFocus = useRef(false);
  const close = () => {
    returnFocus.current = true;
    edit(null);
  };
  // 保存期间按钮是禁用的，等它恢复后再把焦点还回去。
  useEffect(() => {
    if (draft || disabled || !returnFocus.current) return;
    returnFocus.current = false;
    trigger.current?.focus();
  }, [draft, disabled]);
  const value = draft ? parseContextWindow(draft.text) : undefined;

  const detect = async () => {
    const current = ++revision.current;
    setNote(undefined);
    setDetecting(true);
    const result = await requestContextWindow(
      { provider: providerId },
      model.id,
    );
    if (revision.current !== current) return;
    setDetecting(false);
    if (result.contextWindow && result.source)
      setDraft({ text: String(result.contextWindow), source: result.source });
    else
      setNote({
        text: tm(result.message ?? m("未检测到上下文长度，可手动填写")),
      });
  };

  const save = async (next: Draft | null) => {
    const contextWindow = next ? parseContextWindow(next.text) : null;
    if (contextWindow === undefined) return;
    // 没有改动就不写盘，免得把默认值或目录值记成手动填写。
    if (contextWindow === model.contextWindow && next?.source === source) {
      close();
      return;
    }
    revision.current += 1;
    setDetecting(false);
    setNote(undefined);
    try {
      await onSave({
        model: model.id,
        contextWindow,
        ...(next ? { source: next.source } : {}),
      });
      close();
    } catch (cause) {
      setNote({ text: cleanIpcError(cause), error: true });
    }
  };

  const status = !draft
    ? { text: "" }
    : value === undefined
      ? { text: t(CONTEXT_FORMAT_HINT), error: true }
      : detecting
        ? { text: t("正在检测…") }
        : (note ?? {
            text: t("来源：{source}", {
              source: t(CONTEXT_SOURCE_LABELS[draft.source]),
            }),
          });

  return (
    <>
      <div className="pm-item-meta">
        <button
          ref={trigger}
          type="button"
          className="pm-context-btn"
          data-testid={`edit-context-${model.id}`}
          aria-label={t("编辑 {id} 的上下文长度，当前 {size}", {
            id: model.id,
            size: formatContextWindow(model.contextWindow),
          })}
          aria-expanded={draft !== null}
          title={t("{n} token，点击修改", {
            n: model.contextWindow,
          })}
          disabled={disabled}
          onClick={() =>
            draft
              ? edit(null)
              : edit({ text: String(model.contextWindow), source })
          }
        >
          {t("上下文 {size}", {
            size: formatContextWindow(model.contextWindow),
          })}
        </button>
        <span
          className={source === "default" ? "mp-price-unknown" : ""}
          data-testid={`context-source-${model.id}`}
        >
          {t(CONTEXT_SOURCE_LABELS[source])}
        </span>
        {children}
      </div>
      {draft && (
        <div
          className="pm-context-editor"
          data-testid={`context-editor-${model.id}`}
        >
          <div className="context-input-row">
            <input
              ref={focusOnOpen}
              className="text-input mono"
              value={draft.text}
              onChange={(event) =>
                edit({ text: event.target.value, source: "user" })
              }
              onKeyDown={(event) => {
                if (event.nativeEvent.isComposing) return;
                if (event.key === "Enter") void save(draft);
                if (event.key === "Escape") close();
              }}
              aria-label={t("{id} 的上下文长度", { id: model.id })}
              aria-invalid={value === undefined}
              aria-describedby={`${id}-status`}
            />
            <button
              type="button"
              className="btn btn-primary"
              data-testid={`save-context-${model.id}`}
              disabled={disabled || value === undefined}
              onClick={() => void save(draft)}
            >
              {t("保存")}
            </button>
            <button
              type="button"
              className="btn"
              data-testid={`detect-context-${model.id}`}
              disabled={disabled || detecting}
              onClick={() => void detect()}
            >
              {t("重新检测")}
            </button>
            <button
              type="button"
              className="btn"
              data-testid={`reset-context-${model.id}`}
              title={t("改回目录里的数值；目录没有则用默认的 128K")}
              disabled={disabled}
              onClick={() => void save(null)}
            >
              {t("恢复自动")}
            </button>
            <button type="button" className="btn" onClick={close}>
              {t("取消")}
            </button>
          </div>
          <span
            id={`${id}-status`}
            className={`context-status ${status.error ? "is-error" : ""}`}
            role="status"
          >
            {tm(status.text)}
          </span>
          <span className="context-status">
            {t(
              "接口和目录都查不到时，重新检测会发一次极小请求，可能产生少量费用。",
            )}
          </span>
        </div>
      )}
    </>
  );
}
