import { useCallback, useEffect, useState } from "react";
import { cleanIpcError } from "../lib/errors";
import { AddProviderPanel } from "./provider-settings/AddProviderPanel";
import { CustomProviderForm } from "./provider-settings/CustomProviderForm";
import { ProviderDetail } from "./provider-settings/ProviderDetail";
import { ProviderSidebar } from "./provider-settings/ProviderSidebar";
import type { ProviderList } from "./provider-settings/types";
import { t, tm } from "../../i18n";
import { joinSentences } from "../../i18n/format";

type RightMode =
  | { kind: "detail" }
  | { kind: "add" }
  | { kind: "edit"; providerId: string; revision: number };

export function ProviderSettings({
  onChanged,
}: {
  /** 服务商或模型列表变更后通知外层刷新模型分配视图。 */
  onChanged: () => void;
}) {
  const [data, setData] = useState<ProviderList | null>(null);
  const [encryption, setEncryption] = useState(true);
  const [selectedId, setSelectedId] = useState("deepseek");
  const [mode, setMode] = useState<RightMode>({ kind: "detail" });
  const [error, setError] = useState("");

  const refresh = useCallback(async () => {
    const [providers, status] = await Promise.all([
      window.wordhub?.invoke("settings.providers", undefined),
      window.wordhub?.invoke("settings.credentialStatus", undefined),
    ]);
    if (providers) {
      setData(providers);
      setSelectedId((current) =>
        providers.providers.some((item) => item.id === current)
          ? current
          : (providers.providers[0]?.id ?? "deepseek"),
      );
    }
    if (status) setEncryption(status.encryptionAvailable);
  }, []);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  const changed = async () => {
    await refresh();
    onChanged();
  };

  const fail = (cause: unknown) => setError(cleanIpcError(cause));
  const providers = data?.providers ?? [];
  const activeProvider =
    providers.find((item) => item.id === selectedId) ?? providers[0];
  const editingProvider =
    mode.kind === "edit"
      ? providers.find((item) => item.id === mode.providerId)
      : undefined;

  return (
    <section className="panel-section" data-testid="provider-settings">
      <div className="provider-section-head">
        <div>
          <h2>{t("服务商与密钥")}</h2>
          <p className="section-note">
            {joinSentences([
              t("密钥由系统安全存储加密保存，项目文件夹中不会写入密钥。"),
              !encryption && t("（当前系统安全存储不可用，无法保存密钥。）"),
            ])}
          </p>
        </div>
      </div>

      {error && (
        <p
          className="provider-inline-error"
          role="alert"
          style={{ marginTop: 10 }}
        >
          {tm(error)}
        </p>
      )}

      <div className="provider-workbench">
        <ProviderSidebar
          providers={providers}
          selectedId={activeProvider?.id ?? selectedId}
          adding={mode.kind === "add"}
          onSelect={(id) => {
            setError("");
            setSelectedId(id);
            setMode({ kind: "detail" });
          }}
          onStartAdd={() => {
            setError("");
            setMode({ kind: "add" });
          }}
        />

        <div className="provider-main">
          {mode.kind === "add" ? (
            <AddProviderPanel
              presets={data?.presets ?? []}
              encryption={encryption}
              onAddPreset={async (presetId) => {
                await window.wordhub?.invoke("settings.addProvider", {
                  preset: presetId,
                });
                setSelectedId(presetId);
                setMode({ kind: "detail" });
                await changed();
              }}
              onInspectExisting={(providerId) => {
                setSelectedId(providerId);
                setMode({ kind: "detail" });
              }}
              onCustomSaved={async (providerId) => {
                setSelectedId(providerId);
                setMode({ kind: "detail" });
                await changed();
              }}
              onImported={async (providerId) => {
                // 停留在导入面板显示逐项结果，关闭后即是这个服务商的详情。
                setSelectedId(providerId);
                await changed();
              }}
              onClose={() => setMode({ kind: "detail" })}
            />
          ) : mode.kind === "edit" && editingProvider ? (
            <div className="provider-detail-card">
              <CustomProviderForm
                key={`${editingProvider.id}-${mode.revision}`}
                provider={editingProvider}
                encryption={encryption}
                onSaved={async (savedId) => {
                  setSelectedId(savedId);
                  setMode({ kind: "detail" });
                  await changed();
                }}
                onCancel={() => setMode({ kind: "detail" })}
                setError={setError}
              />
            </div>
          ) : activeProvider ? (
            <ProviderDetail
              key={activeProvider.id}
              provider={activeProvider}
              encryption={encryption}
              onChanged={changed}
              onEdit={() =>
                setMode((current) => ({
                  kind: "edit",
                  providerId: activeProvider.id,
                  revision: current.kind === "edit" ? current.revision + 1 : 1,
                }))
              }
              onError={fail}
            />
          ) : (
            <div className="provider-detail-card">
              <p className="section-note">{t("正在读取服务商配置…")}</p>
            </div>
          )}
        </div>
      </div>
    </section>
  );
}
