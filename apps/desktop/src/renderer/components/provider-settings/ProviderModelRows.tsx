import { Plus, Trash2 } from "lucide-react";
import { ContextWindowField, useContextDetection } from "./ContextWindowField";
import {
  EMPTY_ROW,
  type ModelRow,
  type ThinkSetting,
  VISION_LABELS,
  type VisionSetting,
  withRowContext,
  withRowId,
} from "./model-draft";
import type { DetectTarget } from "./types";
import { m, t } from "../../../i18n";

export const THINK_LABELS: Record<ThinkSetting, string> = {
  none: m("不支持思考"),
  auto: m("思考：自动"),
  minimal: m("思考最高 minimal"),
  low: m("思考最高 low"),
  medium: m("思考最高 medium"),
  high: m("思考最高 high"),
  xhigh: m("思考最高 xhigh"),
  max: m("思考最高 max"),
};

export function ProviderModelRows({
  rows,
  target,
  onChange,
}: {
  rows: ModelRow[];
  /** 检测上下文时使用的地址、协议与密钥。 */
  target: DetectTarget;
  onChange: (update: (rows: ModelRow[]) => ModelRow[]) => void;
}) {
  const detection = useContextDetection(target, onChange);
  const updateRow = (index: number, update: (row: ModelRow) => ModelRow) =>
    onChange((current) =>
      current.map((row, i) => (i === index ? update(row) : row)),
    );
  const patchRow = (index: number, patch: Partial<ModelRow>) =>
    updateRow(index, (row) => ({ ...row, ...patch }));

  return (
    <div className="model-rows-stack">
      {rows.map((row, index) => (
        <div
          key={index}
          className="model-row-card"
          data-testid={`model-row-${index}`}
        >
          <div className="model-row-card-head">
            <span className="model-row-index">
              {t("模型 #{n}", { n: index + 1 })}
            </span>
            <button
              type="button"
              className="btn"
              disabled={rows.length === 1}
              onClick={() =>
                onChange((current) => current.filter((_, i) => i !== index))
              }
              aria-label={t("删除模型行-{n}", { n: index })}
            >
              <Trash2 size={12} />
              <span>{t("删除")}</span>
            </button>
          </div>

          <div className="model-row-grid">
            <label className="form-field">
              <span>{t("模型 ID *")}</span>
              <input
                className="text-input mono"
                value={row.id}
                onChange={(event) =>
                  updateRow(index, (current) =>
                    withRowId(current, event.target.value),
                  )
                }
                onBlur={() => detection.auto(index, row)}
                placeholder={t("如 gpt-4o-mini")}
                aria-label={t("模型ID-{n}", { n: index })}
              />
            </label>
            <label className="form-field">
              <span>{t("显示名（可选）")}</span>
              <input
                className="text-input"
                value={row.label}
                onChange={(event) =>
                  patchRow(index, { label: event.target.value })
                }
                placeholder={t("留空则使用 ID")}
                aria-label={t("显示名-{n}", { n: index })}
              />
            </label>
            <label className="form-field">
              <span>{t("思考能力")}</span>
              <select
                className="text-input"
                value={row.think}
                onChange={(event) =>
                  patchRow(index, {
                    think: event.target.value as ThinkSetting,
                  })
                }
                aria-label={t("思考档位-{n}", { n: index })}
              >
                {(Object.keys(THINK_LABELS) as ThinkSetting[]).map((value) => (
                  <option key={value} value={value}>
                    {t(THINK_LABELS[value])}
                  </option>
                ))}
              </select>
            </label>
            <label className="form-field">
              <span>{t("图片输入")}</span>
              <select
                className="text-input"
                value={row.vision}
                onChange={(event) =>
                  patchRow(index, {
                    vision: event.target.value as VisionSetting,
                  })
                }
                aria-label={t("图片输入-{n}", { n: index })}
              >
                {(Object.keys(VISION_LABELS) as VisionSetting[]).map(
                  (value) => (
                    <option key={value} value={value}>
                      {t(VISION_LABELS[value])}
                    </option>
                  ),
                )}
              </select>
            </label>
            <ContextWindowField
              row={row}
              testId={`row-${index}`}
              ariaLabel={t("上下文长度-{n}", { n: index })}
              canDetect={detection.ready}
              onChange={(text) =>
                updateRow(index, (current) => withRowContext(current, text))
              }
              onDetect={() => detection.again(index, row)}
            />
            <label className="form-field">
              <span>{t("最大输出")}</span>
              <input
                className="text-input mono"
                value={row.maxOutput}
                onChange={(event) =>
                  patchRow(index, { maxOutput: event.target.value })
                }
                placeholder={t("默认 8192")}
                aria-label={t("最大输出-{n}", { n: index })}
              />
            </label>
            <label className="form-field">
              <span>{t("输入价 $/1M")}</span>
              <input
                className="text-input mono"
                value={row.input}
                onChange={(event) =>
                  patchRow(index, { input: event.target.value })
                }
                placeholder={t("可留空匹配目录")}
                aria-label={t("输入价格-{n}", { n: index })}
              />
            </label>
            <label className="form-field">
              <span>{t("输出价 $/1M")}</span>
              <input
                className="text-input mono"
                value={row.output}
                onChange={(event) =>
                  patchRow(index, { output: event.target.value })
                }
                placeholder={t("可留空匹配目录")}
                aria-label={t("输出价格-{n}", { n: index })}
              />
            </label>
          </div>
        </div>
      ))}
      <div>
        <button
          type="button"
          className="btn"
          onClick={() => onChange((current) => [...current, { ...EMPTY_ROW }])}
        >
          <Plus size={13} />
          <span>{t("添加模型行")}</span>
        </button>
      </div>
    </div>
  );
}
