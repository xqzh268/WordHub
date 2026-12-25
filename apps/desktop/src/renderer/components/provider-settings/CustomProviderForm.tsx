import type { CommandResults } from "@wordhub/contracts";
import { Radar } from "lucide-react";
import { useState } from "react";
import { cleanIpcError } from "../../lib/errors";
import {
  contextProblem,
  EMPTY_ROW,
  mergeRemoteRows,
  type ModelRow,
  toInputModels,
  toRows,
} from "./model-draft";
import { DETECT_COST_NOTE } from "./ContextWindowField";
import { ProviderModelRows } from "./ProviderModelRows";
import { RemoteModelDiscovery } from "./RemoteModelDiscovery";
import type { CustomInput, ProviderItem } from "./types";
import { m, t, tm } from "../../../i18n";
import { rich } from "../../../i18n/rich";

const API_LABELS: Record<CustomInput["api"], string> = {
  "openai-completions": m("OpenAI 兼容（Chat Completions）"),
  "openai-responses": "OpenAI Responses",
  "anthropic-messages": "Anthropic Messages",
};

type Probe = CommandResults["settings.probeEndpoint"];

const PROBE_STATUS: Record<
  Probe["results"][number]["status"],
  { label: string; tone: string }
> = {
  ok: { label: m("可用"), tone: "is-ok" },
  unsupported: { label: m("不支持"), tone: "" },
  failed: { label: m("请求失败"), tone: "is-error" },
};

function createDraft(provider?: ProviderItem) {
  return {
    id: provider?.id ?? "",
    label: provider?.label ?? "",
    baseUrl: provider?.baseUrl ?? "",
    api: (provider?.api as CustomInput["api"]) ?? "openai-completions",
    apiKey: "",
    models: provider?.models?.length
      ? toRows(provider.models)
      : [{ ...EMPTY_ROW }],
  };
}

export function CustomProviderForm({
  provider,
  encryption,
  onSaved,
  onCancel,
  setError,
}: {
  provider?: ProviderItem;
  encryption: boolean;
  onSaved: (savedId: string) => Promise<void>;
  onCancel?: () => void;
  setError: (message: string) => void;
}) {
  const [custom, setCustom] = useState(() => createDraft(provider));
  const [saving, setSaving] = useState(false);
  const [probe, setProbe] = useState<Probe | null>(null);
  const [probing, setProbing] = useState(false);
  const editing = provider !== undefined;
  const probeModel =
    custom.models.map((row) => row.id.trim()).find(Boolean) ?? "";

  const changeRows = (update: (rows: ModelRow[]) => ModelRow[]) =>
    setCustom((current) => ({ ...current, models: update(current.models) }));

  const runProbe = async () => {
    setError("");
    setProbe(null);
    setProbing(true);
    try {
      const result = await window.wordhub?.invoke("settings.probeEndpoint", {
        baseUrl: custom.baseUrl.trim(),
        model: probeModel,
        provider: provider?.id,
        apiKey: custom.apiKey.trim() || undefined,
      });
      setProbe(result ?? null);
    } catch (cause) {
      setError(cleanIpcError(cause));
    } finally {
      setProbing(false);
    }
  };

  const saveCustom = async () => {
    const problem = contextProblem(custom.models);
    if (problem) {
      setError(problem);
      return;
    }
    setSaving(true);
    try {
      setError("");
      const id = custom.id.trim();
      await window.wordhub?.invoke("settings.addProvider", {
        custom: {
          id,
          label: custom.label.trim(),
          baseUrl: custom.baseUrl.trim(),
          api: custom.api,
          models: toInputModels(custom.models),
          // 编辑后仍记得来源，才能继续“从 CC Switch 更新”。
          origin: provider?.origin,
        },
        replace: editing,
      });
      // 表单里填的密钥一并加密保存，省去再到详情卡片里重填一次。
      if (custom.apiKey.trim() && encryption)
        await window.wordhub?.invoke("settings.setCredential", {
          provider: id,
          secret: custom.apiKey.trim(),
        });
      await onSaved(id);
    } catch (cause) {
      setError(cleanIpcError(cause));
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="custom-provider-form" data-testid="custom-provider-form">
      {editing && (
        <div className="detail-card-head" style={{ marginBottom: 4 }}>
          <div>
            <h3>
              {t("编辑自定义服务商：{name}", {
                name: provider.label,
              })}
            </h3>
            <span className="section-note">
              {t(
                "可修改名称、协议、Base URL 与模型清单，已保存的密钥保持不变。",
              )}
            </span>
          </div>
          {onCancel && (
            <button type="button" className="btn" onClick={onCancel}>
              {t("取消编辑")}
            </button>
          )}
        </div>
      )}

      <div className="form-grid-2">
        <label className="form-field">
          <span>Provider ID *</span>
          <input
            className="text-input mono"
            value={custom.id}
            disabled={editing}
            onChange={(event) =>
              setCustom({ ...custom, id: event.target.value })
            }
            placeholder={t("小写字母/数字/连字符，如 my-gateway")}
            aria-label="Provider ID"
          />
        </label>
        <label className="form-field">
          <span>{t("显示名称")}</span>
          <input
            className="text-input"
            value={custom.label}
            onChange={(event) =>
              setCustom({ ...custom, label: event.target.value })
            }
            placeholder={t("如：我的聚合网关")}
            aria-label={t("Provider 名称")}
          />
        </label>
        <label className="form-field">
          <span>{t("接口协议")}</span>
          <select
            className="text-input"
            value={custom.api}
            onChange={(event) =>
              setCustom({
                ...custom,
                api: event.target.value as CustomInput["api"],
              })
            }
            aria-label={t("接口协议")}
          >
            {Object.entries(API_LABELS).map(([value, label]) => (
              <option key={value} value={value}>
                {t(label)}
              </option>
            ))}
          </select>
        </label>
        <label className="form-field">
          <span>Base URL *</span>
          <input
            className="text-input mono"
            value={custom.baseUrl}
            onChange={(event) => {
              // 检测结果只对当时的地址有效。
              setProbe(null);
              setCustom({ ...custom, baseUrl: event.target.value });
            }}
            placeholder="https://api.example.com/v1"
            aria-label="Base URL"
          />
        </label>
      </div>

      <RemoteModelDiscovery
        baseUrl={custom.baseUrl}
        api={custom.api}
        apiKey={custom.apiKey}
        providerId={provider?.id}
        existingIds={custom.models.map((row) => row.id)}
        onApiKeyChange={(apiKey) =>
          setCustom((current) => ({ ...current, apiKey }))
        }
        onPicked={(models) =>
          changeRows((rows) => mergeRemoteRows(rows, models))
        }
        setError={setError}
      />

      <div className="probe-block">
        <div className="probe-row">
          <button
            type="button"
            className="btn"
            data-testid="probe-endpoint"
            disabled={probing || !custom.baseUrl.trim() || !probeModel}
            onClick={() => void runProbe()}
          >
            <Radar size={12} />
            <span>{probing ? t("检测中…") : t("检测接口协议")}</span>
          </button>
          <span className="probe-note">
            {probeModel
              ? rich(
                  "会用<1> {model} </1>按三种协议各发一次极小请求，共三次，可能产生少量费用。",
                  [(model) => <code className="mono">{model}</code>],
                  { model: probeModel },
                )
              : t(
                  "会用第一个模型（请先填写模型 ID）按三种协议各发一次极小请求，共三次，可能产生少量费用。",
                )}
          </span>
        </div>
        {probe && (
          <ul className="probe-results" role="list" data-testid="probe-results">
            {probe.results.map((item) => (
              <li key={item.api} data-testid={`probe-result-${item.api}`}>
                <span>{t(API_LABELS[item.api])}</span>
                <span
                  className={`section-note ${PROBE_STATUS[item.status].tone}`}
                >
                  {[
                    t(PROBE_STATUS[item.status].label),
                    item.status === "ok" && item.latencyMs !== undefined
                      ? `${item.latencyMs} ms`
                      : "",
                    item.status === "ok"
                      ? ""
                      : item.message && tm(item.message),
                  ]
                    .filter(Boolean)
                    .join(" · ")}
                </span>
              </li>
            ))}
            {probe.recommended && (
              <li>
                <span>
                  {t("推荐使用 {api}", {
                    api: t(API_LABELS[probe.recommended]),
                  })}
                </span>
                {probe.recommended === custom.api ? (
                  <span className="probe-note">{t("当前已选择该协议")}</span>
                ) : (
                  <button
                    type="button"
                    className="btn"
                    data-testid="probe-adopt"
                    onClick={() => {
                      const api = probe.recommended;
                      if (api) setCustom((current) => ({ ...current, api }));
                    }}
                  >
                    {t("采用推荐协议")}
                  </button>
                )}
              </li>
            )}
          </ul>
        )}
      </div>

      <div className="custom-models-section">
        <div className="custom-models-head">
          <strong>{t("模型列表")}</strong>
          <span>
            {t(
              "价格留空时按模型 ID 自动匹配 Pi 内置目录；未命中则标为“价格未知”。思考选“自动”会沿用目录档位，图片输入选“自动”会沿用目录同名模型的能力。",
            )}
          </span>
          <span>{t(DETECT_COST_NOTE)}</span>
        </div>
        <ProviderModelRows
          rows={custom.models}
          target={{
            baseUrl: custom.baseUrl.trim(),
            api: custom.api,
            provider: provider?.id,
            apiKey: custom.apiKey.trim() || undefined,
          }}
          onChange={changeRows}
        />
      </div>

      <div className="credential-row" style={{ marginTop: 4 }}>
        <button
          type="button"
          className="btn btn-primary"
          disabled={saving}
          onClick={() => void saveCustom()}
        >
          {saving
            ? t("保存中…")
            : editing
              ? t("保存修改")
              : t("添加自定义服务商")}
        </button>
        {onCancel && (
          <button type="button" className="btn" onClick={onCancel}>
            {t("取消")}
          </button>
        )}
      </div>

      <p className="section-note">
        {rich(
          editing
            ? m("已保存的密钥保持不变。也可设置环境变量 <1>{name}</1>。")
            : m(
                "保存后即可在服务商详情页配置密钥或测试连接；也可设置环境变量 <1>{name}</1>。",
              ),
          [(name) => <code className="mono">{name}</code>],
          {
            name: custom.id
              ? `${custom.id.toUpperCase().replaceAll("-", "_")}_API_KEY`
              : "<ID>_API_KEY",
          },
        )}
      </p>
    </div>
  );
}
