import type { CommandResults } from "@wordhub/contracts";
import { RotateCcw } from "lucide-react";
import { useState } from "react";
import { agentById, allAgents } from "../lib/agents";
import { cleanIpcError } from "../lib/errors";
import { pickReasoning } from "../lib/models";
import { ModelPicker } from "./ModelPicker";
import { Seal } from "./Seal";

type ModelData = CommandResults["settings.models"];

const SCOPE_LABELS: Record<"project" | "global" | "default", string> = {
  project: "项目专属",
  global: "全局",
  default: "默认",
};

export function ModelAssignmentSection({
  modelData,
  academic,
  onChanged,
}: {
  modelData: ModelData | null;
  academic: boolean;
  onChanged: () => void;
}) {
  const [bulkBusy, setBulkBusy] = useState(false);
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");

  const providers = modelData?.providers ?? [];
  const agents = modelData
    ? modelData.agents
    : allAgents().map((agent) => ({
        id: agent.id,
        displayName: agent.name,
        description: agent.role,
        model: {
          provider: "deepseek",
          id: agent.model,
          reasoning: agent.reasoning,
        },
        modelScope: "default" as const,
        source: "builtin",
      }));

  const hasProjectFolder = modelData?.hasProjectFolder ?? false;
  const activeScopeOverrides = hasProjectFolder
    ? (modelData?.projectOverrideCount ?? 0)
    : (modelData?.globalOverrideCount ?? 0);

  const saveModel = async (
    agentId: string,
    model: { provider: string; id: string; reasoning: string },
  ) => {
    setError("");
    try {
      await window.wordhub?.invoke("settings.setAgentModel", {
        agentId,
        model,
      });
      onChanged();
    } catch (cause) {
      setError(cleanIpcError(cause));
    }
  };

  const resetModel = async (agentId?: string) => {
    setError("");
    setNotice("");
    try {
      await window.wordhub?.invoke("settings.resetAgentModel", {
        ...(agentId ? { agentId } : {}),
      });
      setNotice(
        agentId
          ? `已重置该角色的${hasProjectFolder ? "项目" : "全局"}模型设置`
          : hasProjectFolder
            ? "已恢复全部角色为全局默认模型"
            : "已恢复全部角色为内置默认模型",
      );
      onChanged();
    } catch (cause) {
      setError(cleanIpcError(cause));
    }
  };

  const applyAll = async (providerId: string, modelId: string) => {
    if (!modelData) return;
    setBulkBusy(true);
    setError("");
    setNotice("");
    const supported =
      providers
        .find((item) => item.id === providerId)
        ?.models.find((item) => item.id === modelId)?.supportedReasoning ?? [];
    try {
      // 必须顺序提交：每次都是读-改-写同一个 agent-models.json，并发会互相覆盖。
      for (const agent of modelData.agents) {
        await window.wordhub?.invoke("settings.setAgentModel", {
          agentId: agent.id,
          model: {
            provider: providerId,
            id: modelId,
            reasoning: pickReasoning(supported, agent.model.reasoning),
          },
        });
      }
      setNotice(
        `已为全部 ${modelData.agents.length} 个角色切换到 ${providerId}/${modelId}`,
      );
      onChanged();
    } catch (cause) {
      setError(cleanIpcError(cause));
    } finally {
      setBulkBusy(false);
    }
  };

  return (
    <section className="panel-section" data-testid="model-assignment-section">
      <h2>角色模型分配</h2>
      <p className="section-note">
        为每个 Agent 指定默认使用的服务商模型和思考强度。
        {academic
          ? "记录员在点击“定稿”时整理术语、结论与章节摘要。"
          : "史官在点击“定稿”时抽取事实、写章节摘要。"}
      </p>

      <div className="scope-banner" data-testid="model-scope-banner">
        <div className="scope-banner-info">
          <strong>
            {hasProjectFolder
              ? "作用域：当前项目（.wordhub/agent-models.json）"
              : "作用域：全局默认配置"}
          </strong>
          <span>
            {hasProjectFolder
              ? activeScopeOverrides > 0
                ? `已有 ${activeScopeOverrides} 个角色使用项目专属模型，其余继承全局或内置默认`
                : "当前项目未设置单独覆盖，全部继承全局或内置默认"
              : activeScopeOverrides > 0
                ? `已有 ${activeScopeOverrides} 个角色偏离内置默认`
                : "当前全部角色使用内置默认配置"}
          </span>
        </div>
        {activeScopeOverrides > 0 && (
          <button
            type="button"
            className="btn"
            data-testid="reset-all-agent-models"
            onClick={() => void resetModel()}
          >
            <RotateCcw size={13} />
            <span>
              {hasProjectFolder ? "全部恢复全局默认" : "全部恢复内置默认"}
            </span>
          </button>
        )}
      </div>

      <div className="model-bulk-bar">
        <span className="model-bulk-label">批量统一切换</span>
        <div className="model-bulk-picker">
          <ModelPicker
            providers={providers}
            placeholder={
              bulkBusy ? "正在切换全部角色…" : "为所有角色选用同一模型…"
            }
            ariaLabel="全部角色使用同一模型"
            dataTestId="bulk-agent-model-picker"
            disabled={bulkBusy || !modelData}
            onChange={(providerId, modelId) =>
              void applyAll(providerId, modelId)
            }
          />
        </div>
      </div>

      {(notice || error) && (
        <p
          className={`section-note ${error ? "is-error" : "is-ok"}`}
          role={error ? "alert" : "status"}
          style={{ marginTop: 8, marginBottom: 4 }}
        >
          {error || notice}
        </p>
      )}

      <ul className="model-table" role="list">
        {agents.map((agent) => {
          const meta = agentById(agent.id);
          const provider = providers.find(
            (item) => item.id === agent.model.provider,
          );
          const selectedModel = provider?.models.find(
            (item) => item.id === agent.model.id,
          );
          const reasoningOptions = selectedModel?.supportedReasoning ?? [
            agent.model.reasoning,
          ];
          const scope = agent.modelScope ?? "default";
          const canReset =
            (hasProjectFolder && scope === "project") ||
            (!hasProjectFolder && scope === "global");
          return (
            <li key={agent.id} data-testid={`model-assign-${agent.id}`}>
              <Seal
                glyph={meta.glyph === "?" ? "A" : meta.glyph}
                color={meta.glyph === "?" ? "var(--agent-writer)" : meta.color}
                size={24}
              />
              <div className="mt-role" title={agent.description}>
                <span className="mt-name">{agent.displayName}</span>
                <span
                  className={`mt-scope-badge scope-${scope}`}
                  data-testid={`agent-scope-${agent.id}`}
                >
                  {SCOPE_LABELS[scope]}
                </span>
              </div>
              <div className="mt-picker-cell">
                <ModelPicker
                  providers={providers}
                  value={`${agent.model.provider}/${agent.model.id}`}
                  ariaLabel={`${agent.displayName}模型`}
                  dataTestId={`agent-assign-model-${agent.id}`}
                  disabled={!modelData}
                  onChange={(nextProvider, nextId) => {
                    const providerModel = providers
                      .find((item) => item.id === nextProvider)
                      ?.models.find((item) => item.id === nextId);
                    void saveModel(agent.id, {
                      provider: nextProvider,
                      id: nextId,
                      reasoning: pickReasoning(
                        providerModel?.supportedReasoning ?? [],
                        agent.model.reasoning,
                      ),
                    });
                  }}
                />
              </div>
              <div className="mt-actions-cell">
                <select
                  className="text-input mono mt-reasoning-select"
                  value={agent.model.reasoning}
                  onChange={(event) =>
                    void saveModel(agent.id, {
                      provider: agent.model.provider,
                      id: agent.model.id,
                      reasoning: event.target.value,
                    })
                  }
                  aria-label={`${agent.displayName}思考强度`}
                >
                  {reasoningOptions.map((level) => (
                    <option key={level} value={level}>
                      思考 {level}
                    </option>
                  ))}
                </select>
                {canReset && (
                  <button
                    type="button"
                    className="btn mt-reset-btn"
                    data-testid={`agent-reset-${agent.id}`}
                    aria-label={`重置${agent.displayName}模型`}
                    title={
                      hasProjectFolder
                        ? "清除项目覆盖，恢复全局默认"
                        : "恢复内置默认"
                    }
                    onClick={() => void resetModel(agent.id)}
                  >
                    重置
                  </button>
                )}
              </div>
            </li>
          );
        })}
      </ul>
    </section>
  );
}
