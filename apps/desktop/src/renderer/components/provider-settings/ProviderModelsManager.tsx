import type { CommandPayloads } from "@wordhub/contracts";
import { Brain, Eye, Pin, Plus, RefreshCw, Search, Trash2 } from "lucide-react";
import { useMemo, useState } from "react";
import { cleanIpcError } from "../../lib/errors";
import { formatModelPrice } from "../../lib/models";
import {
  ContextWindowField,
  DETECT_COST_NOTE,
  useContextDetection,
} from "./ContextWindowField";
import { ModelContextEditor } from "./ModelContextEditor";
import {
  catalogEntryToInput,
  contextProblem,
  EMPTY_ROW,
  type ModelRow,
  remoteModelToInput,
  rowToInputModel,
  VISION_LABELS,
  type VisionSetting,
  withRowContext,
  withRowId,
} from "./model-draft";
import { THINK_LABELS } from "./ProviderModelRows";
import { RemoteModelDiscovery } from "./RemoteModelDiscovery";
import type {
  CustomInput,
  ProviderItem,
  ProviderModelItem,
  RemoteModel,
} from "./types";

type FetchApi = CommandPayloads["settings.fetchModels"]["api"];

function resolveFetchApi(api?: string): FetchApi {
  if (
    api === "openai-completions" ||
    api === "openai-responses" ||
    api === "anthropic-messages" ||
    api === "google-generative-ai"
  ) {
    return api;
  }
  return "openai-completions";
}

export function ProviderModelsManager({
  provider,
  onChanged,
  onEditCustom,
}: {
  provider: ProviderItem;
  onChanged: () => Promise<void>;
  onEditCustom?: () => void;
}) {
  const [query, setQuery] = useState("");
  const [tab, setTab] = useState<"all" | "visible" | "pinned">("all");
  const [showSync, setShowSync] = useState(false);
  const [showManualAdd, setShowManualAdd] = useState(false);
  const [manualRow, setManualRow] = useState<ModelRow>(() => ({
    ...EMPTY_ROW,
    think: "auto",
  }));
  const manualDetection = useContextDetection(
    { provider: provider.id },
    (update) => setManualRow((row) => update([row])[0] ?? row),
  );
  const [manualApiKey, setManualApiKey] = useState("");
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");
  const [tests, setTests] = useState<
    Record<string, { ok?: boolean; text: string }>
  >({});

  /** 逐个手动触发：批量测试容易触发限流并产生费用。 */
  const testModel = async (modelId: string) => {
    const report = (result: { ok?: boolean; text: string }) =>
      setTests((current) => ({ ...current, [modelId]: result }));
    report({ text: "测试中…" });
    try {
      const result = await window.wordhub?.invoke("settings.testConnection", {
        provider: provider.id,
        model: modelId,
      });
      report(
        result?.ok
          ? {
              ok: true,
              text:
                result.latencyMs === undefined
                  ? "测试成功"
                  : `测试成功 · ${result.latencyMs} ms`,
            }
          : { ok: false, text: result?.message || "测试失败" },
      );
    } catch (cause) {
      report({ ok: false, text: cleanIpcError(cause) });
    }
  };

  const models = provider.models ?? [];
  const visibleCount = models.filter((m) => m.visible !== false).length;
  const pinnedIds = useMemo(
    () => models.filter((m) => m.pinned).map((m) => m.id),
    [models],
  );
  const unpricedVisible = useMemo(
    () =>
      models.filter(
        (m) => m.pricingSource === "unknown" && m.visible !== false,
      ),
    [models],
  );

  const sortedModels = useMemo(() => {
    return [...models].sort((a, b) => {
      if (Boolean(a.pinned) !== Boolean(b.pinned)) return a.pinned ? -1 : 1;
      if (Boolean(a.isExtra) !== Boolean(b.isExtra)) return a.isExtra ? -1 : 1;
      if ((a.visible !== false) !== (b.visible !== false))
        return a.visible !== false ? -1 : 1;
      return a.id.localeCompare(b.id);
    });
  }, [models]);

  const q = query.trim().toLowerCase();
  const filteredModels = useMemo(
    () =>
      sortedModels.filter((model) => {
        if (tab === "visible" && model.visible === false) return false;
        if (tab === "pinned" && !model.pinned) return false;
        if (q && !`${model.label} ${model.id}`.toLowerCase().includes(q)) {
          return false;
        }
        return true;
      }),
    [sortedModels, tab, q],
  );

  const mutateProvider = async (
    payload: Omit<CommandPayloads["settings.updateProvider"], "id">,
    successNote?: string,
  ) => {
    setBusy(true);
    setError("");
    setNotice("");
    try {
      await window.wordhub?.invoke("settings.updateProvider", {
        id: provider.id,
        ...payload,
      });
      if (successNote) setNotice(successNote);
      await onChanged();
    } catch (cause) {
      setError(cleanIpcError(cause));
    } finally {
      setBusy(false);
    }
  };

  /** 失败时抛出，由就地编辑框显示原因。 */
  const saveContext = async (
    payload: Omit<CommandPayloads["settings.setModelContext"], "provider">,
  ) => {
    setBusy(true);
    setError("");
    setNotice("");
    try {
      await window.wordhub?.invoke("settings.setModelContext", {
        provider: provider.id,
        ...payload,
      });
      await onChanged();
    } finally {
      setBusy(false);
    }
  };

  const toggleVisible = (model: ProviderModelItem, checked: boolean) => {
    const currentVisible = models
      .filter((item) => item.visible !== false)
      .map((item) => item.id);
    const next = checked
      ? [...new Set([...currentVisible, model.id])]
      : currentVisible.filter((id) => id !== model.id);
    if (next.length === 0) {
      setError("每个服务商至少需要保留 1 个可见模型");
      return;
    }
    void mutateProvider({
      visibleModels: next.length >= models.length ? null : next,
    });
  };

  const togglePin = (model: ProviderModelItem) => {
    const next = model.pinned
      ? pinnedIds.filter((id) => id !== model.id)
      : [...pinnedIds, model.id];
    void mutateProvider({ pinnedModels: next });
  };

  const editableModels = (): CustomInput["models"] => {
    if (!provider.userDefined) {
      return models.filter((m) => m.isExtra).map(catalogEntryToInput);
    }
    return models.map(catalogEntryToInput);
  };

  const saveEditableModels = async (
    nextModels: CustomInput["models"],
    successNote: string,
  ) => {
    if (!provider.userDefined) {
      await mutateProvider({ extraModels: nextModels }, successNote);
      return;
    }
    setBusy(true);
    setError("");
    setNotice("");
    try {
      await window.wordhub?.invoke("settings.addProvider", {
        custom: {
          id: provider.id,
          label: provider.label,
          baseUrl: provider.baseUrl ?? "",
          api: (provider.api as CustomInput["api"]) ?? "openai-completions",
          models: nextModels,
          origin: provider.origin,
        },
        replace: true,
      });
      setNotice(successNote);
      await onChanged();
    } catch (cause) {
      setError(cleanIpcError(cause));
    } finally {
      setBusy(false);
    }
  };

  const handlePickedRemote = async (picked: RemoteModel[]) => {
    const current = editableModels();
    const seen = new Set(current.map((item) => item.id));
    const added = picked
      .filter((item) => !seen.has(item.id))
      .map(remoteModelToInput);
    if (added.length === 0) {
      setNotice("所选模型已在服务商列表中");
      setShowSync(false);
      return;
    }
    await saveEditableModels(
      [...current, ...added],
      `已追加 ${added.length} 个模型`,
    );
    setShowSync(false);
  };

  const handleManualAdd = async () => {
    const id = manualRow.id.trim();
    if (!id) {
      setError("请填写要添加的模型 ID");
      return;
    }
    const problem = contextProblem([manualRow]);
    if (problem) {
      setError(problem);
      return;
    }
    const current = editableModels();
    if (current.some((item) => item.id === id)) {
      setError(`模型 ${id} 已在自定义/追加列表中`);
      return;
    }
    await saveEditableModels(
      [...current, rowToInputModel(manualRow)],
      `已添加模型 ${id}`,
    );
    setManualRow({ ...EMPTY_ROW, think: "auto" });
    setShowManualAdd(false);
  };

  const handleDeleteModel = (modelId: string) => {
    const remaining = editableModels().filter((item) => item.id !== modelId);
    void saveEditableModels(remaining, `已移除模型 ${modelId}`);
  };

  const baseUrlForSync = provider.baseUrl ?? provider.defaultBaseUrl ?? "";
  const rendered = filteredModels.slice(0, 100);

  return (
    <section
      className="provider-models-section"
      data-testid="provider-models-manager"
    >
      <div className="provider-models-head">
        <div>
          <h4>模型目录管理</h4>
          <span className="section-note" style={{ margin: 0 }}>
            共 {models.length} 个模型 · 选择器可见 {visibleCount} 个
            {pinnedIds.length > 0 ? ` · 已置顶 ${pinnedIds.length} 个` : ""}
          </span>
        </div>
        <div className="provider-models-actions">
          {baseUrlForSync && (
            <button
              type="button"
              className="btn"
              data-testid="provider-sync-models-btn"
              onClick={() => {
                setError("");
                setShowManualAdd(false);
                setShowSync((v) => !v);
              }}
            >
              <RefreshCw size={12} />
              <span>{showSync ? "收起同步" : "从接口同步"}</span>
            </button>
          )}
          <button
            type="button"
            className="btn"
            data-testid="provider-add-model-btn"
            onClick={() => {
              setError("");
              setShowSync(false);
              setShowManualAdd((v) => !v);
            }}
          >
            <Plus size={12} />
            <span>{showManualAdd ? "取消添加" : "手动添加模型"}</span>
          </button>
        </div>
      </div>

      {unpricedVisible.length > 0 && (
        <p
          className="provider-inline-warn"
          data-testid={`unpriced-${provider.id}`}
        >
          价格未知（预算估算将不计入这部分费用）：
          {unpricedVisible
            .slice(0, 5)
            .map((m) => m.id)
            .join("、")}
          {unpricedVisible.length > 5
            ? ` 等 ${unpricedVisible.length} 个模型`
            : ""}
          {provider.userDefined && onEditCustom
            ? "，可点上方“编辑”补充单价。"
            : "。"}
        </p>
      )}

      {showSync && baseUrlForSync && (
        <div className="inline-drawer">
          <RemoteModelDiscovery
            baseUrl={baseUrlForSync}
            api={resolveFetchApi(provider.api)}
            apiKey={manualApiKey}
            providerId={provider.id}
            existingIds={models.map((m) => m.id)}
            showApiKeyField={!provider.auth.configured}
            onApiKeyChange={setManualApiKey}
            triggerLabel="拉取 /models 列表"
            onPicked={(picked) => void handlePickedRemote(picked)}
            setError={setError}
          />
        </div>
      )}

      {showManualAdd && (
        <div
          className="inline-drawer model-row-card"
          data-testid="add-extra-model-form"
        >
          <div className="model-row-grid">
            <label className="form-field">
              <span>模型 ID *</span>
              <input
                className="text-input mono"
                value={manualRow.id}
                onChange={(event) =>
                  setManualRow((row) => withRowId(row, event.target.value))
                }
                onBlur={() => manualDetection.auto(0, manualRow)}
                placeholder="如 deepseek-chat-proxy"
                aria-label="新增模型ID"
              />
            </label>
            <label className="form-field">
              <span>显示名称</span>
              <input
                className="text-input"
                value={manualRow.label}
                onChange={(event) =>
                  setManualRow({ ...manualRow, label: event.target.value })
                }
                placeholder="留空则使用模型 ID"
                aria-label="新增模型显示名"
              />
            </label>
            <label className="form-field">
              <span>思考能力</span>
              <select
                className="text-input"
                value={manualRow.think}
                onChange={(event) =>
                  setManualRow({
                    ...manualRow,
                    think: event.target.value as ModelRow["think"],
                  })
                }
                aria-label="新增模型思考档位"
              >
                {Object.entries(THINK_LABELS).map(([val, label]) => (
                  <option key={val} value={val}>
                    {label}
                  </option>
                ))}
              </select>
            </label>
            <label className="form-field">
              <span>图片输入</span>
              <select
                className="text-input"
                value={manualRow.vision}
                onChange={(event) =>
                  setManualRow({
                    ...manualRow,
                    vision: event.target.value as VisionSetting,
                  })
                }
                aria-label="新增模型图片输入"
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
            <ContextWindowField
              row={manualRow}
              testId="new"
              ariaLabel="新增模型上下文"
              canDetect={manualDetection.ready}
              onChange={(text) =>
                setManualRow((row) => withRowContext(row, text))
              }
              onDetect={() => manualDetection.again(0, manualRow)}
            />
            <label className="form-field">
              <span>输入价 $/1M</span>
              <input
                className="text-input mono"
                value={manualRow.input}
                onChange={(event) =>
                  setManualRow({ ...manualRow, input: event.target.value })
                }
                placeholder="可留空"
                aria-label="新增模型输入价格"
              />
            </label>
            <label className="form-field">
              <span>输出价 $/1M</span>
              <input
                className="text-input mono"
                value={manualRow.output}
                onChange={(event) =>
                  setManualRow({ ...manualRow, output: event.target.value })
                }
                placeholder="可留空"
                aria-label="新增模型输出价格"
              />
            </label>
          </div>
          <span className="probe-note">{DETECT_COST_NOTE}</span>
          <div className="credential-row" style={{ marginTop: 6 }}>
            <button
              type="button"
              className="btn btn-primary"
              disabled={busy || !manualRow.id.trim()}
              onClick={() => void handleManualAdd()}
            >
              确认添加
            </button>
            <button
              type="button"
              className="btn"
              onClick={() => setShowManualAdd(false)}
            >
              取消
            </button>
          </div>
        </div>
      )}

      <div className="pm-toolbar">
        <div className="mp-search-input-wrap" style={{ flex: 1 }}>
          <Search size={14} className="mp-search-icon" />
          <input
            className="text-input mp-search-input"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder={`筛选 ${models.length} 个模型…`}
            aria-label="筛选服务商模型"
            data-testid="provider-models-filter"
          />
        </div>

        <div className="pm-filter-pills" role="group" aria-label="模型筛选视图">
          {(
            [
              ["all", "全部"],
              ["visible", "仅可见"],
              ["pinned", "已置顶"],
            ] as const
          ).map(([id, label]) => (
            <button
              key={id}
              type="button"
              className={`pm-pill ${tab === id ? "is-active" : ""}`}
              onClick={() => setTab(id)}
            >
              {label}
            </button>
          ))}
        </div>

        <div className="pm-bulk-actions">
          {q && filteredModels.length > 0 && (
            <button
              type="button"
              className="btn"
              disabled={busy}
              onClick={() =>
                void mutateProvider(
                  { visibleModels: filteredModels.map((m) => m.id) },
                  `已仅保留匹配“${query.trim()}”的 ${filteredModels.length} 个模型在选择器显示`,
                )
              }
            >
              <Eye size={12} />
              <span>仅保留匹配项</span>
            </button>
          )}
          {pinnedIds.length > 0 && visibleCount !== pinnedIds.length && (
            <button
              type="button"
              className="btn"
              disabled={busy}
              onClick={() =>
                void mutateProvider(
                  { visibleModels: pinnedIds },
                  `已将选择器收敛为 ${pinnedIds.length} 个已置顶模型`,
                )
              }
            >
              仅显示已置顶
            </button>
          )}
          {visibleCount < models.length && (
            <button
              type="button"
              className="btn"
              disabled={busy}
              onClick={() =>
                void mutateProvider(
                  { visibleModels: null },
                  "已恢复全部模型可见",
                )
              }
            >
              全部显示
            </button>
          )}
        </div>
      </div>

      {(error || notice) && (
        <p
          className={`section-note ${error ? "is-error" : "is-ok"}`}
          role={error ? "alert" : "status"}
          style={{ margin: "2px 0" }}
        >
          {error || notice}
        </p>
      )}

      <ul className="pm-list" role="list">
        {rendered.map((model) => {
          const test = tests[model.id];
          const canDelete =
            Boolean(model.isExtra) ||
            (provider.userDefined && models.length > 1);
          return (
            <li
              key={model.id}
              className={`pm-item ${model.visible === false ? "is-hidden-model" : ""}`}
              data-testid={`provider-model-row-${model.id}`}
            >
              <label
                className="pm-check-wrap"
                title="是否在模型选择器中优先展示"
              >
                <input
                  type="checkbox"
                  checked={model.visible !== false}
                  disabled={busy}
                  onChange={(event) =>
                    toggleVisible(model, event.target.checked)
                  }
                  aria-label={`显示模型 ${model.id}`}
                />
              </label>

              <div className="pm-item-main">
                <div className="pm-item-title">
                  <strong>{model.label}</strong>
                  <code className="mono">{model.id}</code>
                  {model.isExtra && <span className="tag">自定义追加</span>}
                </div>
                <ModelContextEditor
                  model={model}
                  providerId={provider.id}
                  disabled={busy}
                  onSave={saveContext}
                >
                  <span>·</span>
                  <span
                    className={
                      model.pricingSource === "unknown"
                        ? "mp-price-unknown"
                        : ""
                    }
                  >
                    {formatModelPrice(model.pricing, model.pricingSource)}
                  </span>
                  {model.supportsReasoning && (
                    <>
                      <span>·</span>
                      <span className="pm-reason">
                        <Brain size={11} />
                        支持思考
                      </span>
                    </>
                  )}
                  {model.supportsImages === true && (
                    <>
                      <span>·</span>
                      <span className="pm-reason">
                        <Eye size={11} />
                        支持图片
                      </span>
                    </>
                  )}
                </ModelContextEditor>
                {test && (
                  <div
                    className={`pm-test-result ${test.ok === undefined ? "" : test.ok ? "is-ok" : "is-error"}`}
                    role="status"
                    data-testid={`test-model-result-${model.id}`}
                  >
                    {test.text}
                  </div>
                )}
              </div>

              <div className="pm-item-actions">
                <button
                  type="button"
                  className="btn pm-test-btn"
                  data-testid={`test-model-${model.id}`}
                  aria-label={`测试模型 ${model.id}`}
                  title="向该模型发送一次极小请求"
                  disabled={test !== undefined && test.ok === undefined}
                  onClick={() => void testModel(model.id)}
                >
                  测试
                </button>
                <button
                  type="button"
                  className={`icon-btn sm pm-pin-btn ${model.pinned ? "is-pinned" : ""}`}
                  aria-label={`置顶模型 ${model.id}`}
                  aria-pressed={Boolean(model.pinned)}
                  title={model.pinned ? "取消置顶" : "置顶到常用模型"}
                  disabled={busy}
                  onClick={() => togglePin(model)}
                >
                  <Pin size={13} />
                </button>
                {canDelete && (
                  <button
                    type="button"
                    className="icon-btn sm pm-del-btn"
                    aria-label={`删除模型 ${model.id}`}
                    title="移除该模型"
                    disabled={busy}
                    onClick={() => handleDeleteModel(model.id)}
                  >
                    <Trash2 size={13} />
                  </button>
                )}
              </div>
            </li>
          );
        })}
        {filteredModels.length > 100 && (
          <li className="pm-truncated-note">
            当前匹配 {filteredModels.length} 个模型，仅渲染前 100
            条；输入更具体关键词即可精准定位。
          </li>
        )}
        {filteredModels.length === 0 && (
          <li className="pm-truncated-note">没有符合当前条件的模型。</li>
        )}
      </ul>
    </section>
  );
}
