import {
  ChevronRight,
  Eye,
  EyeOff,
  Pencil,
  RefreshCw,
  Trash2,
} from "lucide-react";
import type { CommandResults } from "@wordhub/contracts";
import { useState } from "react";
import { cleanIpcError } from "../../lib/errors";
import { apiProtocolLabel } from "../../lib/models";
import { ProviderModelsManager } from "./ProviderModelsManager";
import type { ProviderItem } from "./types";
import { m, t, tm } from "../../../i18n";
import { rich } from "../../../i18n/rich";

function authStatusLabel(auth: ProviderItem["auth"]) {
  if (!auth.configured) return { text: t("尚未配置密钥"), tone: "is-warn" };
  if (auth.source === "stored credential")
    return { text: t("密钥已加密保存"), tone: "is-ok" };
  return {
    text: t("使用环境变量 {source}", { source: auth.source ?? "" }).trim(),
    tone: "is-ok",
  };
}

function balanceText(balance: CommandResults["settings.providerBalance"]) {
  if (!balance.supported) return t("该服务商没有可用的余额接口");
  if (balance.remaining === undefined)
    return tm(balance.message ?? m("接口没有返回余额"));
  const amount = `${Number(balance.remaining.toFixed(4))} ${balance.unit ?? ""}`;
  return [
    t("剩余 {amount}", { amount: amount.trim() }),
    balance.planName,
    balance.message && tm(balance.message),
  ]
    .filter(Boolean)
    .join(" · ");
}

export function ProviderDetail({
  provider,
  encryption,
  onChanged,
  onEdit,
  onError,
}: {
  provider: ProviderItem;
  encryption: boolean;
  onChanged: () => Promise<void>;
  onEdit: () => void;
  onError: (cause: unknown) => void;
}) {
  const [secret, setSecret] = useState("");
  const [showSecret, setShowSecret] = useState(false);
  const [baseUrlInput, setBaseUrlInput] = useState(
    () => provider.baseUrl ?? provider.defaultBaseUrl ?? "",
  );
  const [testModel, setTestModel] = useState("");
  const [testing, setTesting] = useState(false);
  const [testResult, setTestResult] = useState<{
    ok?: boolean;
    text: string;
  } | null>(null);
  const [connNote, setConnNote] = useState<{
    ok: boolean;
    text: string;
  } | null>(null);
  const [confirmRemove, setConfirmRemove] = useState(false);
  const [savingUrl, setSavingUrl] = useState(false);
  const [updating, setUpdating] = useState(false);
  const [checkingBalance, setCheckingBalance] = useState(false);
  const [balance, setBalance] = useState<{
    ok?: boolean;
    text: string;
  } | null>(null);

  const authBadge = authStatusLabel(provider.auth);
  const hasCustomBaseUrl =
    !provider.userDefined &&
    Boolean(
      provider.baseUrl &&
        provider.defaultBaseUrl &&
        provider.baseUrl !== provider.defaultBaseUrl,
    );

  const saveSecret = async () => {
    const trimmed = secret.trim();
    if (!trimmed) return;
    try {
      await window.wordhub?.invoke("settings.setCredential", {
        provider: provider.id,
        secret: trimmed,
      });
      setSecret("");
      setConnNote({ ok: true, text: t("密钥已加密保存") });
      await onChanged();
    } catch (cause) {
      setConnNote({ ok: false, text: cleanIpcError(cause) });
    }
  };

  const removeSecret = async () => {
    try {
      await window.wordhub?.invoke("settings.deleteCredential", {
        provider: provider.id,
      });
      setConnNote({ ok: true, text: t("已删除保存的密钥") });
      await onChanged();
    } catch (cause) {
      setConnNote({ ok: false, text: cleanIpcError(cause) });
    }
  };

  const saveBaseUrl = async (nextUrl: string | null) => {
    setSavingUrl(true);
    setConnNote(null);
    try {
      await window.wordhub?.invoke("settings.updateProvider", {
        id: provider.id,
        baseUrl: nextUrl,
      });
      if (nextUrl === null) {
        setBaseUrlInput(provider.defaultBaseUrl ?? "");
        setConnNote({ ok: true, text: t("已恢复官方默认接口地址") });
      } else {
        setBaseUrlInput(nextUrl.trim().replace(/\/+$/u, ""));
        setConnNote({ ok: true, text: t("已更新接口地址并生效") });
      }
      await onChanged();
    } catch (cause) {
      setConnNote({ ok: false, text: cleanIpcError(cause) });
    } finally {
      setSavingUrl(false);
    }
  };

  const runTest = async () => {
    setTesting(true);
    setTestResult({ text: t("测试连接中…") });
    try {
      const result = await window.wordhub?.invoke("settings.testConnection", {
        provider: provider.id,
        model: testModel || undefined,
      });
      setTestResult({
        ok: Boolean(result?.ok),
        text: tm(result?.message ?? m("测试完成")),
      });
    } catch (cause) {
      setTestResult({ ok: false, text: cleanIpcError(cause) });
    } finally {
      setTesting(false);
    }
  };

  const queryBalance = async () => {
    setCheckingBalance(true);
    setBalance({ text: t("查询中…") });
    try {
      const result = await window.wordhub?.invoke("settings.providerBalance", {
        provider: provider.id,
      });
      setBalance(
        result
          ? {
              ok:
                result.supported && result.remaining === undefined
                  ? false
                  : undefined,
              text: balanceText(result),
            }
          : null,
      );
    } catch (cause) {
      setBalance({ ok: false, text: cleanIpcError(cause) });
    } finally {
      setCheckingBalance(false);
    }
  };

  /** 对同一来源再导入一次：地址、协议、密钥以 CC Switch 为准，模型不变。 */
  const updateFromCcSwitch = async (key: string) => {
    setUpdating(true);
    setConnNote(null);
    try {
      const done = await window.wordhub?.invoke("settings.importCcSwitch", {
        items: [{ key, models: [] }],
      });
      const result = done?.results[0];
      setConnNote(
        result?.ok
          ? { ok: true, text: t("已从 CC Switch 更新地址、协议和密钥") }
          : { ok: false, text: tm(result?.message ?? m("更新失败")) },
      );
      setBalance(null);
      await onChanged();
    } catch (cause) {
      setConnNote({ ok: false, text: cleanIpcError(cause) });
    } finally {
      setUpdating(false);
    }
  };

  const toggleEnabled = async (enabled: boolean) => {
    setConnNote(null);
    try {
      await window.wordhub?.invoke("settings.setProviderEnabled", {
        id: provider.id,
        enabled,
      });
      setConnNote({
        ok: true,
        text: enabled ? t("已启用服务商") : t("已停用，模型不再出现在选择器中"),
      });
      await onChanged();
    } catch (cause) {
      setConnNote({ ok: false, text: cleanIpcError(cause) });
    }
  };

  const removeProvider = async () => {
    setConfirmRemove(false);
    try {
      await window.wordhub?.invoke("settings.removeProvider", {
        id: provider.id,
      });
      await window.wordhub?.invoke("settings.deleteCredential", {
        provider: provider.id,
      });
      await onChanged();
    } catch (cause) {
      onError(cause);
    }
  };

  const visibleModels = provider.models.filter((m) => m.visible !== false);
  const testCandidates =
    visibleModels.length > 0 ? visibleModels : provider.models;

  return (
    <div
      className="provider-detail-card"
      data-testid={`provider-detail-${provider.id}`}
    >
      <div className="detail-card-head">
        <div className="detail-head-title">
          <h3>{provider.label}</h3>
          {!provider.enabled && (
            <span className="tag tag-danger">{t("已停用")}</span>
          )}
        </div>
        <label className="toggle-row">
          <input
            type="checkbox"
            checked={provider.enabled}
            onChange={(event) => void toggleEnabled(event.target.checked)}
            aria-label={t("启用{label}", { label: provider.label })}
          />
          <span>{t("启用")}</span>
        </label>
      </div>

      <div className="detail-block">
        <div className="detail-row">
          <span className="detail-label">{t("密钥")}</span>
          <span className={`detail-auth-badge ${authBadge.tone}`}>
            {authBadge.text}
          </span>
          {provider.auth.source === "stored credential" && (
            <button
              type="button"
              className="btn btn-danger"
              onClick={() => void removeSecret()}
            >
              {t("删除已保存的密钥")}
            </button>
          )}
        </div>
        <div className="credential-row">
          <div className="secret-input-wrap">
            <input
              className="text-input mono"
              type={showSecret ? "text" : "password"}
              value={secret}
              onChange={(event) => setSecret(event.target.value)}
              placeholder={
                provider.auth.configured
                  ? t("输入新密钥以替换（不会回显）")
                  : t("输入密钥，由系统安全存储加密保存")
              }
              aria-label={`${provider.label} API key`}
            />
            <button
              type="button"
              className="icon-btn sm secret-eye-btn"
              aria-label={showSecret ? t("隐藏密钥") : t("显示密钥")}
              onClick={() => setShowSecret((v) => !v)}
            >
              {showSecret ? <EyeOff size={13} /> : <Eye size={13} />}
            </button>
          </div>
          <button
            type="button"
            className="btn btn-primary"
            disabled={!secret.trim() || !encryption}
            onClick={() => void saveSecret()}
          >
            {t("保存")}
          </button>
          <button
            type="button"
            className="btn"
            disabled={testing}
            onClick={() => void runTest()}
          >
            {testing ? t("测试中…") : t("测试连接")}
          </button>
        </div>
        {(connNote || testResult) && (
          <div className="detail-block">
            {connNote && (
              <p
                className={`section-note ${connNote.ok ? "is-ok" : "is-error"}`}
              >
                {tm(connNote.text)}
              </p>
            )}
            {testResult && (
              <p
                className={`section-note ${testResult.ok === undefined ? "" : testResult.ok ? "is-ok" : "is-error"}`}
                data-testid={`test-result-${provider.id}`}
              >
                {tm(testResult.text)}
              </p>
            )}
          </div>
        )}
      </div>

      <div className="detail-row">
        <span className="detail-label">{t("余额")}</span>
        {balance && (
          <span
            className={`detail-balance ${balance.ok === false ? "is-error" : ""}`}
            role="status"
            data-testid="provider-balance"
          >
            {tm(balance.text)}
          </span>
        )}
        <button
          type="button"
          className="btn"
          data-testid="provider-balance-btn"
          disabled={checkingBalance || !provider.auth.configured}
          onClick={() => void queryBalance()}
        >
          {t("查询余额")}
        </button>
      </div>

      <details className="detail-advanced" data-testid="provider-advanced">
        <summary>
          <ChevronRight size={14} strokeWidth={1.6} aria-hidden />
          {t("高级设置")}
        </summary>
        <div className="detail-advanced-body">
          <div className="detail-block">
            <div className="detail-meta">
              <span>
                {provider.userDefined ? t("自定义服务商") : t("预设服务商")}
              </span>
              <span>{apiProtocolLabel(provider.api)}</span>
              <code>{provider.id}</code>
              {provider.origin && (
                <span
                  data-testid="provider-origin"
                  title={t("来源配置：{key}", { key: provider.origin.key })}
                >
                  {t("来自 CC Switch")}
                </span>
              )}
            </div>
            {(provider.origin ||
              provider.userDefined ||
              provider.removable) && (
              <div className="detail-head-actions">
                {provider.origin && (
                  <button
                    type="button"
                    className="btn"
                    data-testid="ccs-update"
                    title={t(
                      "重新读取 CC Switch 中的地址、协议和密钥，模型不变",
                    )}
                    disabled={updating || !encryption}
                    onClick={() => {
                      if (provider.origin)
                        void updateFromCcSwitch(provider.origin.key);
                    }}
                  >
                    <RefreshCw size={12} className={updating ? "spin" : ""} />
                    <span>
                      {updating ? t("更新中…") : t("从 CC Switch 更新")}
                    </span>
                  </button>
                )}
                {provider.userDefined && (
                  <button
                    type="button"
                    className="btn"
                    onClick={onEdit}
                    aria-label={t("编辑{label}", { label: provider.label })}
                  >
                    <Pencil size={12} />
                    <span>{t("编辑")}</span>
                  </button>
                )}
                {provider.removable &&
                  (confirmRemove ? (
                    <>
                      <button
                        type="button"
                        className="btn btn-danger"
                        onClick={() => void removeProvider()}
                      >
                        {t("确认移除（同时删除密钥）")}
                      </button>
                      <button
                        type="button"
                        className="btn"
                        onClick={() => setConfirmRemove(false)}
                      >
                        {t("取消")}
                      </button>
                    </>
                  ) : (
                    <button
                      type="button"
                      className="btn btn-danger"
                      onClick={() => setConfirmRemove(true)}
                    >
                      <Trash2 size={12} />
                      <span>{t("移除")}</span>
                    </button>
                  ))}
              </div>
            )}
          </div>

          <div className="detail-block">
            <div className="detail-row">
              <span className="detail-label">{t("接口地址")}</span>
              {hasCustomBaseUrl && (
                <span className="tag">{t("已自定义中转地址")}</span>
              )}
            </div>
            {provider.userDefined ? (
              <div className="detail-row">
                <code className="mono">{provider.baseUrl || t("未设置")}</code>
                <button type="button" className="btn" onClick={onEdit}>
                  {t("修改配置")}
                </button>
              </div>
            ) : (
              <>
                <div className="credential-row">
                  <input
                    className="text-input mono"
                    value={baseUrlInput}
                    onChange={(event) => setBaseUrlInput(event.target.value)}
                    placeholder={provider.defaultBaseUrl ?? "https://..."}
                    aria-label={`${provider.label} Base URL`}
                  />
                  <button
                    type="button"
                    className="btn"
                    disabled={
                      savingUrl ||
                      !baseUrlInput.trim() ||
                      baseUrlInput.trim().replace(/\/+$/u, "") ===
                        (provider.baseUrl ?? "").replace(/\/+$/u, "")
                    }
                    onClick={() => void saveBaseUrl(baseUrlInput)}
                  >
                    {t("保存地址")}
                  </button>
                  {hasCustomBaseUrl && (
                    <button
                      type="button"
                      className="btn"
                      disabled={savingUrl}
                      onClick={() => void saveBaseUrl(null)}
                    >
                      {t("恢复默认")}
                    </button>
                  )}
                </div>
                {provider.defaultBaseUrl && (
                  <span className="detail-hint">
                    {rich(
                      "官方默认：<1>{url}</1>（如需走代理或中转站可直接修改后保存）",
                      [(url) => <code>{url}</code>],
                      { url: provider.defaultBaseUrl },
                    )}
                  </span>
                )}
              </>
            )}
          </div>

          {testCandidates.length > 1 && (
            <div className="detail-block">
              <span className="detail-label">{t("测试用模型")}</span>
              <select
                className="text-input"
                value={testModel}
                onChange={(event) => setTestModel(event.target.value)}
                aria-label={t("{label}测试用模型", { label: provider.label })}
              >
                <option value="">{t("自动选最便宜的")}</option>
                {testCandidates.slice(0, 80).map((model) => (
                  <option key={model.id} value={model.id}>
                    {model.label}
                  </option>
                ))}
              </select>
            </div>
          )}

          <ProviderModelsManager
            provider={provider}
            onChanged={onChanged}
            onEditCustom={provider.userDefined ? onEdit : undefined}
          />
        </div>
      </details>
    </div>
  );
}
