import { Plus, Trash2 } from "lucide-react";
import {
  EMPTY_ROW,
  type ModelRow,
  type ThinkSetting,
  VISION_LABELS,
  type VisionSetting,
} from "./model-draft";

export const THINK_LABELS: Record<ThinkSetting, string> = {
  none: "不支持思考",
  auto: "思考：自动",
  minimal: "思考最高 minimal",
  low: "思考最高 low",
  medium: "思考最高 medium",
  high: "思考最高 high",
  xhigh: "思考最高 xhigh",
  max: "思考最高 max",
};

export function ProviderModelRows({
  rows,
  onChange,
}: {
  rows: ModelRow[];
  onChange: (update: (rows: ModelRow[]) => ModelRow[]) => void;
}) {
  const patchRow = (index: number, patch: Partial<ModelRow>) =>
    onChange((current) =>
      current.map((row, i) => (i === index ? { ...row, ...patch } : row)),
    );

  return (
    <div className="model-rows-stack">
      {rows.map((row, index) => (
        <div
          key={index}
          className="model-row-card"
          data-testid={`model-row-${index}`}
        >
          <div className="model-row-card-head">
            <span className="model-row-index">模型 #{index + 1}</span>
            <button
              type="button"
              className="btn model-row-delete"
              disabled={rows.length === 1}
              onClick={() =>
                onChange((current) => current.filter((_, i) => i !== index))
              }
              aria-label={`删除模型行-${index}`}
            >
              <Trash2 size={12} />
              <span>删除</span>
            </button>
          </div>

          <div className="model-row-grid">
            <label className="form-field">
              <span>模型 ID *</span>
              <input
                className="text-input mono"
                value={row.id}
                onChange={(event) =>
                  patchRow(index, { id: event.target.value })
                }
                placeholder="如 gpt-4o-mini"
                aria-label={`模型ID-${index}`}
              />
            </label>
            <label className="form-field">
              <span>显示名（可选）</span>
              <input
                className="text-input"
                value={row.label}
                onChange={(event) =>
                  patchRow(index, { label: event.target.value })
                }
                placeholder="留空则使用 ID"
                aria-label={`显示名-${index}`}
              />
            </label>
            <label className="form-field">
              <span>思考能力</span>
              <select
                className="text-input"
                value={row.think}
                onChange={(event) =>
                  patchRow(index, {
                    think: event.target.value as ThinkSetting,
                  })
                }
                aria-label={`思考档位-${index}`}
              >
                {(Object.keys(THINK_LABELS) as ThinkSetting[]).map((value) => (
                  <option key={value} value={value}>
                    {THINK_LABELS[value]}
                  </option>
                ))}
              </select>
            </label>
            <label className="form-field">
              <span>图片输入</span>
              <select
                className="text-input"
                value={row.vision}
                onChange={(event) =>
                  patchRow(index, {
                    vision: event.target.value as VisionSetting,
                  })
                }
                aria-label={`图片输入-${index}`}
              >
                {(Object.keys(VISION_LABELS) as VisionSetting[]).map(
                  (value) => (
                    <option key={value} value={value}>
                      {VISION_LABELS[value]}
                    </option>
                  ),
                )}
              </select>
            </label>
            <label className="form-field">
              <span>上下文长度</span>
              <input
                className="text-input mono"
                value={row.contextWindow}
                onChange={(event) =>
                  patchRow(index, { contextWindow: event.target.value })
                }
                placeholder="默认 128000"
                aria-label={`上下文长度-${index}`}
              />
            </label>
            <label className="form-field">
              <span>最大输出</span>
              <input
                className="text-input mono"
                value={row.maxOutput}
                onChange={(event) =>
                  patchRow(index, { maxOutput: event.target.value })
                }
                placeholder="默认 8192"
                aria-label={`最大输出-${index}`}
              />
            </label>
            <label className="form-field">
              <span>输入价 $/1M</span>
              <input
                className="text-input mono"
                value={row.input}
                onChange={(event) =>
                  patchRow(index, { input: event.target.value })
                }
                placeholder="可留空匹配目录"
                aria-label={`输入价格-${index}`}
              />
            </label>
            <label className="form-field">
              <span>输出价 $/1M</span>
              <input
                className="text-input mono"
                value={row.output}
                onChange={(event) =>
                  patchRow(index, { output: event.target.value })
                }
                placeholder="可留空匹配目录"
                aria-label={`输出价格-${index}`}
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
          <span>添加模型行</span>
        </button>
      </div>
    </div>
  );
}
