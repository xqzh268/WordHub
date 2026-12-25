import type { CommandPayloads } from "@wordhub/contracts";
import { RefreshCw } from "lucide-react";
import { useState } from "react";
import { cleanIpcError } from "../../lib/errors";
import { formatContextWindow } from "../../lib/models";
import type { RemoteModel } from "./types";
import { t } from "../../../i18n";

type FetchApi = CommandPayloads["settings.fetchModels"]["api"];

export function RemoteModelDiscovery({
  baseUrl,
  api,
  apiKey,
  providerId,
  existingIds,
  onApiKeyChange,
  onPicked,
  setError,
  showApiKeyField = true,
  triggerLabel = t("从接口获取模型"),
}: {
  baseUrl: string;
  api: FetchApi;
  apiKey?: string;
  providerId?: string;
  existingIds: readonly string[];
  onApiKeyChange?: (apiKey: string) => void;
  onPicked: (models: RemoteModel[]) => void;
  setError: (message: string) => void;
  showApiKeyField?: boolean;
  triggerLabel?: string;
}) {
  const [remote, setRemote] = useState<RemoteModel[] | null>(null);
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [remoteFilter, setRemoteFilter] = useState("");
  const [fetching, setFetching] = useState(false);

  const matches = (model: RemoteModel) =>
    `${model.id} ${model.label}`
      .toLowerCase()
      .includes(remoteFilter.trim().toLowerCase());

  const fetchRemote = async () => {
    setError("");
    setFetching(true);
    try {
      const result = await window.wordhub?.invoke("settings.fetchModels", {
        baseUrl: baseUrl.trim(),
        api,
        provider: providerId,
        apiKey: apiKey?.trim() || undefined,
      });
      const list = result?.models ?? [];
      const existing = new Set(existingIds.map((id) => id.trim()));
      setRemote(list);
      setRemoteFilter("");
      // 模型不多时默认全选新模型；网关动辄上百个，让用户自己挑。
      setPicked(
        new Set(
          list.length <= 20
            ? list.filter((m) => !existing.has(m.id)).map((m) => m.id)
            : [],
        ),
      );
      if (list.length === 0)
        setError(t("接口返回了空的模型列表，请手动填写模型ID"));
    } catch (cause) {
      setRemote(null);
      setError(cleanIpcError(cause));
    } finally {
      setFetching(false);
    }
  };

  const addPicked = () => {
    if (!remote) return;
    onPicked(remote.filter((model) => picked.has(model.id)));
    setRemote(null);
    setPicked(new Set());
  };

  const visibleRemote = (remote ?? []).filter(matches);

  return (
    <div className="remote-discovery-block">
      <div className="credential-row">
        {showApiKeyField && (
          <input
            className="text-input mono"
            type="password"
            value={apiKey ?? ""}
            onChange={(event) => onApiKeyChange?.(event.target.value)}
            placeholder={
              providerId !== undefined
                ? t("API key（留空则沿用已保存的密钥）")
                : t("API key（可选；用于拉取模型，保存时一并加密存储）")
            }
            aria-label={t("自定义服务商API key")}
          />
        )}
        <button
          type="button"
          className="btn"
          disabled={!baseUrl.trim() || fetching}
          onClick={() => void fetchRemote()}
        >
          <RefreshCw size={12} className={fetching ? "spin" : ""} />
          <span>{fetching ? t("获取中…") : triggerLabel}</span>
        </button>
      </div>
      {remote && remote.length > 0 && (
        <div className="remote-models-box" data-testid="remote-models">
          <div className="credential-row">
            <input
              className="text-input"
              value={remoteFilter}
              onChange={(event) => setRemoteFilter(event.target.value)}
              placeholder={t("筛选 {n} 个模型", { n: remote.length })}
              aria-label={t("筛选接口模型")}
            />
            <button
              type="button"
              className="btn"
              onClick={() =>
                setPicked((current) => {
                  const next = new Set(current);
                  for (const model of visibleRemote) next.add(model.id);
                  return next;
                })
              }
            >
              {t("全选筛选结果")}
            </button>
            <button
              type="button"
              className="btn"
              onClick={() => setPicked(new Set())}
            >
              {t("清空")}
            </button>
          </div>
          <div className="remote-models-list">
            {visibleRemote.slice(0, 150).map((model) => (
              <label key={model.id} className="remote-model-option">
                <input
                  type="checkbox"
                  checked={picked.has(model.id)}
                  onChange={(event) =>
                    setPicked((current) => {
                      const next = new Set(current);
                      if (event.target.checked) next.add(model.id);
                      else next.delete(model.id);
                      return next;
                    })
                  }
                  aria-label={t("选择模型 {id}", { id: model.id })}
                />
                <span className="mono">{model.id}</span>
                <span className="remote-model-meta">
                  {[
                    formatContextWindow(model.contextWindow),
                    model.reasoning ? t("思考") : "",
                    model.source === "unknown" ? t("价格未知") : "",
                  ]
                    .filter(Boolean)
                    .join(" · ")}
                </span>
              </label>
            ))}
            {visibleRemote.length > 150 && (
              <p className="section-note" style={{ margin: "6px 0 0" }}>
                {t("已展示前 150 项（共 {n} 项匹配），请继续输入关键词过滤。", {
                  n: visibleRemote.length,
                })}
              </p>
            )}
          </div>
          <div className="credential-row">
            <button
              type="button"
              className="btn btn-primary"
              disabled={picked.size === 0}
              onClick={addPicked}
            >
              {t("添加选中的 {n} 个模型", { n: picked.size })}
            </button>
            <button
              type="button"
              className="btn"
              onClick={() => setRemote(null)}
            >
              {t("关闭列表")}
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
