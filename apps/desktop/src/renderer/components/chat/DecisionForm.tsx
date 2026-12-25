import {
  DECISION_KIND_LABELS,
  DECISION_KINDS,
  type DecisionKind,
} from "@wordhub/contracts";
import { type KeyboardEvent, useEffect, useRef, useState } from "react";
import { cleanIpcError } from "../../lib/errors";
import { remainingChars } from "./decisionView";
import { t, tm } from "../../../i18n";

/** 编辑框的开合；关闭后焦点回到打开它的按钮。 */
export function useFormToggle() {
  const [open, setOpen] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const wasOpen = useRef(false);
  useEffect(() => {
    if (wasOpen.current && !open) trigger.current?.focus();
    wasOpen.current = open;
  }, [open]);
  return { open, setOpen, trigger };
}

/** 修改、新增、记为项目决定共用。保存失败时留在原处，输入不丢。 */
export function DecisionForm({
  text: initialText = "",
  kind: initialKind = "constraint",
  note,
  busy = false,
  onSave,
  onClose,
}: {
  text?: string;
  kind?: DecisionKind;
  note?: string;
  busy?: boolean;
  onSave: (text: string, kind: DecisionKind) => Promise<void>;
  onClose: () => void;
}) {
  const [text, setText] = useState(initialText);
  const [kind, setKind] = useState(initialKind);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const form = useRef<HTMLFormElement>(null);
  const input = useRef<HTMLTextAreaElement>(null);
  const remaining = remainingChars(text);
  const waiting = busy || saving;
  const ready = !waiting && !!text.trim() && remaining >= 0;

  useEffect(() => {
    const node = input.current;
    node?.focus();
    node?.setSelectionRange(node.value.length, node.value.length);
    form.current?.scrollIntoView({ block: "nearest" });
  }, []);

  const save = async () => {
    if (!ready) return;
    setSaving(true);
    setError("");
    try {
      await onSave(text.trim(), kind);
      onClose();
    } catch (cause) {
      setError(cleanIpcError(cause));
    } finally {
      setSaving(false);
    }
  };
  const onKeyDown = (event: KeyboardEvent) => {
    // 输入法选字时的 Esc 与回车不算
    if (event.nativeEvent.isComposing) return;
    if (event.key === "Escape" && !waiting) {
      event.preventDefault();
      event.stopPropagation();
      onClose();
    } else if (event.key === "Enter" && (event.ctrlKey || event.metaKey)) {
      event.preventDefault();
      void save();
    }
  };

  return (
    <form
      ref={form}
      className="decision-form"
      data-testid="decision-form"
      onKeyDown={onKeyDown}
      onSubmit={(event) => {
        event.preventDefault();
        void save();
      }}
    >
      <textarea
        ref={input}
        aria-label={t("决定内容")}
        data-testid="decision-text"
        value={text}
        readOnly={waiting}
        onChange={(event) => setText(event.target.value)}
      />
      {note && <p>{note}</p>}
      <div className="decision-form-row">
        <select
          aria-label={t("类别")}
          data-testid="decision-kind"
          value={kind}
          disabled={waiting}
          onChange={(event) => setKind(event.target.value as DecisionKind)}
        >
          {DECISION_KINDS.map((value) => (
            <option key={value} value={value}>
              {tm(DECISION_KIND_LABELS[value])}
            </option>
          ))}
        </select>
        <span className={remaining < 0 ? "summary-error" : undefined}>
          {remaining < 0
            ? t("超出 {n} 字", { n: -remaining })
            : t("还可输入 {n} 字", { n: remaining })}
        </span>
        <button
          type="button"
          className="btn"
          disabled={waiting}
          onClick={onClose}
        >
          {t("取消")}
        </button>
        <button
          type="submit"
          className="btn btn-primary"
          data-testid="decision-save"
          title="Ctrl+Enter"
          disabled={!ready}
        >
          {t("保存")}
        </button>
      </div>
      {error && (
        <p className="summary-error" role="alert">
          {tm(error)}
        </p>
      )}
    </form>
  );
}
