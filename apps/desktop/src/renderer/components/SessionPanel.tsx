import { Plus, RotateCw } from "lucide-react";
import type { CommandResults } from "@wordhub/contracts";
import { useCallback, useEffect, useState } from "react";
import {
  agentName,
  agentRole,
  allAgents,
  customAgentsFromModels,
  WORKER_LABEL,
} from "../lib/agents";
import { sessionTitle } from "../lib/names";
import { AgentForm } from "./AgentForm";
import { ModelPicker } from "./ModelPicker";
import { pickReasoning, shortModel } from "../lib/models";
import { useWorkbench } from "../state/store";
import { ProjectControls } from "./ProjectControls";
import { AgentDot } from "./AgentDot";
import { m, t, tm } from "../../i18n";

type ModelData = CommandResults["settings.models"];

/** 错误信息形如“<路径>/AGENT.md: <原因>”，界面只显示原因。 */
const splitAgentError = (error: string) => {
  const marker = "AGENT.md: ";
  const index = error.indexOf(marker);
  const at = index < 0 ? 0 : index + marker.length;
  return { path: error.slice(0, at), reason: tm(error.slice(at)) };
};

export function SessionPanel() {
  const project = useWorkbench((s) => s.project);
  const sessions = useWorkbench((s) => s.sessions);
  const activeId = useWorkbench((s) => s.activeSessionId);
  const worker = useWorkbench((s) => s.worker);
  const activeRunId = useWorkbench((s) => s.activeRunId);
  const modelsVersion = useWorkbench((s) => s.modelsVersion);
  useWorkbench((s) => s.customAgents);
  const sessionActions = useWorkbench.getState();
  const [modelData, setModelData] = useState<ModelData | null>(null);
  const [pickerFor, setPickerFor] = useState<string | null>(null);
  /** 打开中的自建 Agent 表单："new" 新建，其余为正在编辑的标识 */
  const [formFor, setFormFor] = useState<string | null>(null);

  const reloadModels = useCallback(() => {
    void window.wordhub
      ?.invoke("settings.models", undefined)
      .then((data) => {
        setModelData(data);
        // 项目里自建的 Agent：登记到渲染端注册表，名字、头像、@ 才能认出它们
        useWorkbench
          .getState()
          .setCustomAgents(customAgentsFromModels(data.agents));
      })
      .catch(() => undefined);
  }, []);
  // 切换项目、设置页或这里改了模型后重新读取；项目文件夹或类型不同，角色和逐 Agent 配置也可能不同。
  useEffect(reloadModels, [
    reloadModels,
    modelsVersion,
    project.folder,
    project.kind,
  ]);
  // 回到窗口时重新读取：在外部编辑器里新增或修改了 AGENT.md，不用重启就能看到
  useEffect(() => {
    window.addEventListener("focus", reloadModels);
    return () => window.removeEventListener("focus", reloadModels);
  }, [reloadModels]);

  const agentErrors = (modelData?.errors ?? []).map(splitAgentError);

  const working = (agentId: string): boolean =>
    sessions.some((session) =>
      session.items.some(
        (item) =>
          item.kind === "agent" &&
          item.agentId === agentId &&
          (item.status === "thinking" || item.status === "streaming"),
      ),
    );

  /** 当前会话里该 Agent 最近一次实际运行所用的模型（来自 run.started）。 */
  const lastUsed = (agentId: string) => {
    const items = sessions.find((session) => session.id === activeId)?.items;
    for (let i = (items?.length ?? 0) - 1; i >= 0; i -= 1) {
      const item = items?.[i];
      if (item?.kind === "agent" && item.agentId === agentId && item.model)
        return { model: item.model, reasoning: item.reasoningLevel };
    }
    return undefined;
  };
  const saveModel = (
    agentId: string,
    model: { provider: string; id: string; reasoning: string },
  ) =>
    void window.wordhub
      ?.invoke("settings.setAgentModel", { agentId, model })
      .then(() => sessionActions.bumpModels());

  return (
    <aside className="sessions" aria-label={t("项目与会话")}>
      <div className="sessions-scroll">
        <ProjectControls />

        <div className="section-head">
          <span>{t("会话")}</span>
          <button
            className="icon-btn sm tip tip-below"
            data-tip={t("新会话")}
            aria-label={t("新会话")}
            onClick={sessionActions.newSession}
          >
            <Plus size={15} strokeWidth={1.5} />
          </button>
        </div>
        <ul className="session-list" role="list">
          {sessions.map((session) => (
            <li key={session.id}>
              <button
                className={`session-row ${session.id === activeId ? "active" : ""}`}
                onClick={() => sessionActions.selectSession(session.id)}
              >
                <span className="session-title">
                  {sessionTitle(session.title)}
                </span>
                {session.items.some(
                  (item) => item.kind === "approval" && !item.resolved,
                ) && <span className="badge-dot" title={t("有待裁决事项")} />}
              </button>
            </li>
          ))}
        </ul>

        <div className="section-head">
          <span>Agents</span>
        </div>
        <ul className="agent-list" role="list">
          {allAgents().map((agent) => {
            const configured = modelData?.agents.find(
              (item) => item.id === agent.id,
            )?.model;
            const configuredKey = `${configured?.provider ?? ""}/${configured?.id ?? ""}`;
            const used = lastUsed(agent.id);
            const isWorking = working(agent.id);
            // 运行中显示实际在用的模型，否则显示已配置的模型
            const shownId =
              isWorking && used ? used.model : (configured?.id ?? agent.model);
            const shownReasoning =
              isWorking && used?.reasoning
                ? used.reasoning
                : (configured?.reasoning ?? agent.reasoning);
            const mentionable = agent.id !== "observer";
            const name = agentName(agent);
            const providers = modelData?.providers ?? [];
            const currentModel = providers
              .find((item) => item.id === configured?.provider)
              ?.models.find((item) => item.id === configured?.id);
            const levels = currentModel?.supportedReasoning ?? [
              configured?.reasoning ?? agent.reasoning,
            ];
            return (
              <li key={agent.id} data-testid={`agent-${agent.id}`}>
                <div className="agent-line">
                  <button
                    className="agent-row"
                    onClick={() => mentionable && sessionActions.mention(name)}
                    title={
                      mentionable
                        ? `@${name} · ${agentRole(agent)}`
                        : t("{name} · {role}（定稿时自动运行，不单独对话）", {
                            name,
                            role: agentRole(agent),
                          })
                    }
                  >
                    <AgentDot color={agent.color} />
                    <span className="agent-name">{name}</span>
                    {isWorking && (
                      <span className="pulse-dot" aria-label={t("工作中")} />
                    )}
                  </button>
                  <button
                    className="agent-model"
                    data-testid={`agent-model-${agent.id}`}
                    aria-expanded={pickerFor === agent.id}
                    onClick={() =>
                      setPickerFor(pickerFor === agent.id ? null : agent.id)
                    }
                    title={
                      used
                        ? t(
                            "已配置 {configured} · 最近一次实际使用 {used}。点击切换",
                            {
                              configured: configuredKey,
                              used: [used.model, used.reasoning]
                                .filter(Boolean)
                                .join(" / "),
                            },
                          )
                        : t("已配置 {configured}。点击切换", {
                            configured: configuredKey,
                          })
                    }
                    aria-label={t("{name}的模型：{model}，思考 {level}", {
                      name,
                      model: shownId,
                      level: shownReasoning,
                    })}
                  >
                    <span className="agent-model-id">
                      {shortModel(shownId)}
                    </span>
                    <span className="agent-model-level">
                      {` · ${shownReasoning}`}
                    </span>
                  </button>
                </div>
                {pickerFor === agent.id && configured && (
                  <div className="agent-picker" data-testid="agent-picker">
                    {modelData?.agents.find((item) => item.id === agent.id)
                      ?.source === "project" && (
                      <button
                        type="button"
                        className="btn"
                        data-testid={`agent-edit-${agent.id}`}
                        onClick={() => setFormFor(agent.id)}
                      >
                        {t("编辑这个 Agent…")}
                      </button>
                    )}
                    <ModelPicker
                      compact
                      providers={providers}
                      value={`${configured.provider}/${configured.id}`}
                      ariaLabel={t("{name}模型", { name })}
                      dataTestId={`sidebar-model-picker-${agent.id}`}
                      onChange={(provider, id) => {
                        const supported =
                          providers
                            .find((item) => item.id === provider)
                            ?.models.find((item) => item.id === id)
                            ?.supportedReasoning ?? [];
                        saveModel(agent.id, {
                          provider,
                          id,
                          reasoning: pickReasoning(
                            supported,
                            configured.reasoning,
                          ),
                        });
                      }}
                    />
                    <select
                      className="text-input mono"
                      value={configured.reasoning}
                      aria-label={t("{name}思考强度", { name })}
                      onChange={(event) =>
                        saveModel(agent.id, {
                          provider: configured.provider,
                          id: configured.id,
                          reasoning: event.target.value,
                        })
                      }
                    >
                      {levels.map((level) => (
                        <option key={level} value={level}>
                          {t("思考 {level}", { level })}
                        </option>
                      ))}
                    </select>
                  </div>
                )}
              </li>
            );
          })}
          {agentErrors.length > 0 && (
            <li>
              <p
                className="agent-config-error"
                role="status"
                data-testid="agent-config-errors"
                title={agentErrors
                  .map(({ path, reason }) => path + reason)
                  .join("\n")}
              >
                {t(
                  agentErrors.length > 1
                    ? m(
                        "有 {n} 个 Agent 配置没有生效：{reason}（另有更多，悬停查看）",
                      )
                    : m("有 {n} 个 Agent 配置没有生效：{reason}"),
                  {
                    n: agentErrors.length,
                    reason: agentErrors[0]?.reason,
                  },
                )}
              </p>
            </li>
          )}
          <li>
            <button
              className="agent-row add"
              data-testid="agent-new"
              disabled={!project.folder || !modelData}
              title={
                project.folder
                  ? t("新建一个只属于这个项目的 Agent")
                  : t("先链接写作文件夹：自建 Agent 保存在项目里")
              }
              onClick={() => setFormFor("new")}
            >
              <Plus size={14} strokeWidth={1.5} aria-hidden="true" />
              <span className="agent-name">{t("新建 Agent")}</span>
            </button>
          </li>
        </ul>
      </div>

      <footer className="sessions-foot">
        <span
          className={`status-dot ${worker} ${activeRunId ? "busy" : ""}`}
          aria-hidden="true"
        />
        <span data-testid="worker-status">
          {t(WORKER_LABEL[activeRunId ? "busy" : worker] ?? worker)}
        </span>
        {(worker === "crashed" || worker === "stopped") && (
          <button
            className="icon-btn sm tip"
            data-tip={t("重启后台")}
            aria-label={t("重启后台")}
            onClick={() => void sessionActions.restartWorker()}
          >
            <RotateCw size={14} strokeWidth={1.5} />
          </button>
        )}
      </footer>
      {formFor && modelData && (
        <AgentForm
          models={modelData}
          editing={formFor === "new" ? null : formFor}
          onClose={() => setFormFor(null)}
        />
      )}
    </aside>
  );
}
