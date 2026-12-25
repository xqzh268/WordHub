import { Plus } from "lucide-react";
import type { ProviderItem } from "./types";
import { t } from "../../../i18n";

function authSummary(auth: ProviderItem["auth"]) {
  if (!auth.configured) return t("尚未配置密钥");
  if (auth.source === "stored credential") return t("密钥已加密保存");
  return t("环境变量 {source}", { source: auth.source ?? "" }).trim();
}

export function ProviderSidebar({
  providers,
  selectedId,
  adding,
  onSelect,
  onStartAdd,
}: {
  providers: ProviderItem[];
  selectedId: string;
  adding: boolean;
  onSelect: (id: string) => void;
  onStartAdd: () => void;
}) {
  return (
    <aside className="provider-sidebar" aria-label={t("服务商列表")}>
      <div className="provider-sidebar-head">
        <strong>{t("已配置服务商")}</strong>
        <button
          type="button"
          className="btn btn-accent provider-add-btn"
          data-testid="provider-add-btn"
          onClick={onStartAdd}
        >
          <Plus size={13} />
          <span>{t("添加服务商")}</span>
        </button>
      </div>

      <ul className="provider-sidebar-list" role="list">
        {providers.map((provider) => {
          const active = !adding && provider.id === selectedId;
          const statusClass = !provider.enabled
            ? "is-off"
            : provider.auth.configured
              ? "is-ready"
              : "is-warn";
          const visible = provider.visibleCount ?? provider.modelCount;
          const modelSummary =
            visible < provider.modelCount
              ? t("{visible}/{n} 模型", {
                  n: provider.modelCount,
                  visible,
                })
              : t("{n} 模型", { n: provider.modelCount });
          return (
            <li key={provider.id}>
              <button
                type="button"
                className={`provider-sidebar-item ${active ? "is-active" : ""}`}
                data-testid={`provider-${provider.id}`}
                aria-current={active ? "true" : undefined}
                onClick={() => onSelect(provider.id)}
              >
                <span className="psi-top">
                  <span
                    className={`psi-dot ${statusClass}`}
                    aria-hidden="true"
                  />
                  <span className="psi-name">{provider.label}</span>
                  <span className="psi-kind">
                    {!provider.enabled
                      ? t("已停用")
                      : provider.userDefined
                        ? t("自定义")
                        : t("预设")}
                  </span>
                </span>
                <span className="psi-sub">
                  <span>{modelSummary}</span>
                  <span>·</span>
                  <span
                    className={
                      provider.auth.configured ? "psi-auth-ok" : "psi-auth-warn"
                    }
                  >
                    {authSummary(provider.auth)}
                  </span>
                </span>
              </button>
            </li>
          );
        })}
      </ul>
    </aside>
  );
}
