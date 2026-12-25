import { Check, Plus, Search, X } from "lucide-react";
import { useMemo, useState } from "react";
import { cleanIpcError } from "../../lib/errors";
import { apiProtocolLabel } from "../../lib/models";
import { CcSwitchImportPanel } from "./CcSwitchImportPanel";
import { CustomProviderForm } from "./CustomProviderForm";
import type { ProviderPresetItem } from "./types";
import { t, tm } from "../../../i18n";

const POPULAR_PRESETS = new Set([
  "openai",
  "anthropic",
  "google",
  "openrouter",
  "moonshotai-cn",
  "qwen-token-plan-cn",
  "minimax-cn",
  "zai-coding-cn",
]);

type AddMode = "preset" | "custom" | "ccswitch";

export function AddProviderPanel({
  presets,
  encryption,
  initialMode = "preset",
  onAddPreset,
  onInspectExisting,
  onCustomSaved,
  onImported,
  onClose,
}: {
  presets: ProviderPresetItem[];
  encryption: boolean;
  initialMode?: AddMode;
  onAddPreset: (presetId: string) => Promise<void>;
  onInspectExisting: (providerId: string) => void;
  onCustomSaved: (providerId: string) => Promise<void>;
  onImported: (providerId: string) => Promise<void>;
  onClose: () => void;
}) {
  const [mode, setMode] = useState<AddMode>(initialMode);
  const [query, setQuery] = useState("");
  const [busyId, setBusyId] = useState("");
  const [error, setError] = useState("");

  const q = query.trim().toLowerCase();
  const filteredPresets = useMemo(
    () =>
      presets.filter(
        (item) =>
          !q ||
          `${item.label} ${item.id} ${item.baseUrl ?? ""}`
            .toLowerCase()
            .includes(q),
      ),
    [presets, q],
  );
  const quickRecommendations = useMemo(
    () => presets.filter((item) => !item.added && POPULAR_PRESETS.has(item.id)),
    [presets],
  );

  const handleAddPreset = async (id: string) => {
    setBusyId(id);
    setError("");
    try {
      await onAddPreset(id);
    } catch (cause) {
      setError(cleanIpcError(cause));
    } finally {
      setBusyId("");
    }
  };

  return (
    <div className="provider-detail-card" data-testid="add-provider-panel">
      <div className="detail-card-head">
        <div>
          <h3>{t("添加服务商")}</h3>
          <span className="section-note">
            {t(
              "从 Pi 内置目录一键启用官方服务商，或接入任意 OpenAI / Anthropic 兼容中转站。",
            )}
          </span>
        </div>
        <button
          type="button"
          className="btn"
          onClick={onClose}
          aria-label={t("关闭添加服务商面板")}
        >
          <X size={13} />
          <span>{t("返回详情")}</span>
        </button>
      </div>

      <div className="add-mode-tabs" role="tablist" aria-label={t("添加方式")}>
        <button
          type="button"
          role="tab"
          aria-selected={mode === "preset"}
          data-testid="add-mode-preset"
          className={`add-mode-tab ${mode === "preset" ? "is-active" : ""}`}
          onClick={() => {
            setError("");
            setMode("preset");
          }}
        >
          {t("预设服务商目录（{n}）", { n: presets.length })}
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={mode === "custom"}
          data-testid="add-mode-custom"
          className={`add-mode-tab ${mode === "custom" ? "is-active" : ""}`}
          onClick={() => {
            setError("");
            setMode("custom");
          }}
        >
          {t("自定义服务商…")}
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={mode === "ccswitch"}
          data-testid="add-mode-ccswitch"
          className={`add-mode-tab ${mode === "ccswitch" ? "is-active" : ""}`}
          onClick={() => {
            setError("");
            setMode("ccswitch");
          }}
        >
          {t("从 CC Switch 导入")}
        </button>
      </div>

      {error && (
        <p className="provider-inline-error" role="alert">
          {tm(error)}
        </p>
      )}

      {mode === "preset" ? (
        <div className="preset-browser">
          <div className="mp-search-input-wrap">
            <Search size={14} className="mp-search-icon" />
            <input
              className="text-input mp-search-input"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              placeholder={t("搜索预设服务商名称、ID 或域名…")}
              aria-label={t("搜索预设服务商")}
            />
          </div>

          {!q && quickRecommendations.length > 0 && (
            <div className="preset-quick-row">
              <span className="preset-quick-label">{t("常用推荐")}</span>
              <div className="preset-quick-chips">
                {quickRecommendations.map((item) => (
                  <button
                    key={item.id}
                    type="button"
                    className="btn preset-quick-chip"
                    data-testid={`preset-quick-${item.id}`}
                    disabled={Boolean(busyId)}
                    onClick={() => void handleAddPreset(item.id)}
                  >
                    <Plus size={12} />
                    <span>{item.label}</span>
                  </button>
                ))}
              </div>
            </div>
          )}

          <div className="preset-grid" data-testid="preset-list">
            {filteredPresets.map((item) => (
              <div
                key={item.id}
                className={`preset-card ${item.added ? "is-added" : ""}`}
                data-testid={`preset-card-${item.id}`}
              >
                <div className="preset-card-info">
                  <div className="preset-card-title">
                    <strong>{item.label}</strong>
                    <span className="tag">{apiProtocolLabel(item.api)}</span>
                  </div>
                  <div className="preset-card-meta">
                    <code className="mono">{item.id}</code>
                    <span>·</span>
                    <span>
                      {t("{n} 个模型", {
                        n: item.modelCount,
                      })}
                    </span>
                  </div>
                  {item.baseUrl && (
                    <div className="preset-card-url mono" title={item.baseUrl}>
                      {item.baseUrl}
                    </div>
                  )}
                </div>
                {item.added ? (
                  <button
                    type="button"
                    className="btn"
                    onClick={() => onInspectExisting(item.id)}
                  >
                    <Check size={12} />
                    <span>{t("已添加")}</span>
                  </button>
                ) : (
                  <button
                    type="button"
                    className="btn btn-accent"
                    data-testid={`preset-add-${item.id}`}
                    disabled={Boolean(busyId)}
                    onClick={() => void handleAddPreset(item.id)}
                  >
                    <Plus size={12} />
                    <span>{busyId === item.id ? t("添加中…") : t("添加")}</span>
                  </button>
                )}
              </div>
            ))}
            {filteredPresets.length === 0 && (
              <p className="section-note" style={{ margin: "10px 0" }}>
                {t(
                  "没有找到匹配的预设服务商，可切换到「自定义服务商」手动接入。",
                )}
              </p>
            )}
          </div>
        </div>
      ) : mode === "ccswitch" ? (
        <CcSwitchImportPanel
          encryption={encryption}
          onImported={onImported}
          onInspect={onInspectExisting}
        />
      ) : (
        <CustomProviderForm
          encryption={encryption}
          onSaved={onCustomSaved}
          onCancel={onClose}
          setError={setError}
        />
      )}
    </div>
  );
}
