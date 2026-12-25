import { useId, useRef } from "react";
import { cleanIpcError } from "../../lib/errors";
import { CONTEXT_FORMAT_HINT } from "../../lib/models";
import {
  CONTEXT_SOURCE_LABELS,
  contextInvalid,
  type ModelRow,
  settleDetection,
} from "./model-draft";
import type { ContextDetection, DetectTarget } from "./types";
import { m, t, tm } from "../../../i18n";

export const DETECT_COST_NOTE = m(
  "填好模型 ID 后会自动检测上下文长度：先查接口和内置目录，都没有时发一次极小请求，可能产生少量费用。",
);

/** 检测失败也当作“没检测到”，不打断填写。 */
export async function requestContextWindow(
  target: DetectTarget,
  model: string,
): Promise<ContextDetection> {
  try {
    return (
      (await window.wordhub?.invoke("settings.detectContextWindow", {
        ...target,
        model,
      })) ?? {}
    );
  } catch (cause) {
    return { message: cleanIpcError(cause) };
  }
}

/** 表单行的上下文检测：同一地址、密钥与模型 ID 只自动请求一次。 */
export function useContextDetection(
  target: DetectTarget,
  onChange: (update: (rows: ModelRow[]) => ModelRow[]) => void,
) {
  const requests = useRef(new Map<string, Promise<ContextDetection>>());
  const lastToken = useRef(0);
  const latest = useRef(target);
  latest.current = target;
  const keyOf = ({ baseUrl, api, provider, apiKey }: DetectTarget) =>
    JSON.stringify([baseUrl, api, provider, apiKey]);
  // 表单里有地址栏时以它为准，留空就先不检测。
  const ready =
    target.baseUrl === undefined
      ? Boolean(target.provider)
      : target.baseUrl !== "";

  const detect = async (index: number, row: ModelRow, again: boolean) => {
    const model = row.id.trim();
    if (!ready || !model) return;
    const targetKey = keyOf(target);
    const key = `${targetKey} ${model}`;
    const cached = again ? undefined : requests.current.get(key);
    const request = cached ?? requestContextWindow(target, model);
    requests.current.set(key, request);
    const token = ++lastToken.current;
    onChange((rows) =>
      rows.map((item, i) =>
        i === index && item.id.trim() === model
          ? { ...item, detection: { token, status: "pending" } }
          : item,
      ),
    );
    const result = await request;
    // 等待期间改了地址、协议或密钥，这个结果就不再可信。
    const current = keyOf(latest.current) === targetKey;
    onChange((rows) =>
      settleDetection(rows, token, current ? result : undefined),
    );
  };

  return {
    ready,
    /** 模型 ID 失焦时调用；已有数值或正在检测时不做任何事。 */
    auto: (index: number, row: ModelRow) => {
      if (row.contextWindow.trim() || row.detection?.status === "pending")
        return;
      void detect(index, row, false);
    },
    again: (index: number, row: ModelRow) => void detect(index, row, true),
  };
}

function fieldStatus(row: ModelRow): { text: string; tone: string } {
  const filled = row.contextWindow.trim() !== "";
  if (contextInvalid(row.contextWindow))
    return { text: t(CONTEXT_FORMAT_HINT), tone: "is-error" };
  if (row.detection?.status === "pending")
    return { text: t("正在检测…"), tone: "" };
  if (row.detection?.status === "missing")
    return {
      text: filled
        ? t("未检测到，保留当前数值")
        : t("未检测到，将按 128K 处理，可手动填写"),
      tone: "is-default",
    };
  if (!filled) return { text: "", tone: "" };
  const source = row.contextSource ?? "user";
  return {
    text: t(CONTEXT_SOURCE_LABELS[source]),
    tone: source === "default" ? "is-default" : "",
  };
}

export function ContextWindowField({
  row,
  testId,
  ariaLabel,
  canDetect,
  onChange,
  onDetect,
}: {
  row: ModelRow;
  testId: string;
  ariaLabel: string;
  canDetect: boolean;
  onChange: (text: string) => void;
  onDetect: () => void;
}) {
  const id = useId();
  const status = fieldStatus(row);
  return (
    <div className="form-field">
      <label htmlFor={id}>{t("上下文长度")}</label>
      <div className="context-input-row">
        <input
          id={id}
          className="text-input mono"
          value={row.contextWindow}
          onChange={(event) => onChange(event.target.value)}
          placeholder={t("如 200K、1M；留空自动")}
          aria-label={ariaLabel}
          aria-invalid={contextInvalid(row.contextWindow)}
          aria-describedby={`${id}-status`}
        />
        <button
          type="button"
          className="btn"
          data-testid={`detect-context-${testId}`}
          aria-label={t("检测{field}", { field: ariaLabel })}
          disabled={
            !canDetect || !row.id.trim() || row.detection?.status === "pending"
          }
          onClick={onDetect}
        >
          {t("检测")}
        </button>
      </div>
      <span
        id={`${id}-status`}
        className={`context-status ${status.tone}`}
        role="status"
        title={row.detection?.message && tm(row.detection.message)}
        data-testid={`context-source-${testId}`}
      >
        {status.text}
      </span>
    </div>
  );
}
