import { Plus } from "lucide-react";
import type { ProviderItem } from "./types";

function authSummary(auth: ProviderItem["auth"]) {
  if (!auth.configured) return "尚未配置密钥";
  if (auth.source === "stored credential") return "密钥已加密保存";
  return `环境变量 ${auth.source ?? ""}`.trim();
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
    <aside className="provider-sidebar" aria-label="服务商列表">
      <div className="provider-sidebar-head">
        <strong>已配置服务商</strong>
        <button
          type="button"
          className="btn btn-primary provider-add-btn"
          data-testid="provider-add-btn"
          onClick={onStartAdd}
        >
          <Plus size={13} />
          <span>添加服务商</span>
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
              ? `${visible}/${provider.modelCount} 模型`
              : `${provider.modelCount} 模型`;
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
                      ? "已停用"
                      : provider.userDefined
                        ? "自定义"
                        : "预设"}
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
