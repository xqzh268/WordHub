import {
  addRunUsage,
  contextCompactedNotice,
  toolTarget,
} from "@wordhub/contracts";
import type { Ctx } from "./context";
import { readContextManifest } from "./contextManifest";
import type { RunMessage } from "./messages";
import { toolLabel } from "../lib/agents";
import type { ToolStep } from "./types";
import { uid } from "./util";
import { m } from "../../i18n";

/** 处理本组消息；识别并处理返回 true，否则返回 false 交给下一组。 */
export function handleRun(
  { set, get, sessionId, patchItems, patchRun }: Ctx,
  message: RunMessage,
): boolean {
  const runId = message.runId;
  switch (message.type) {
    case "run.started":
      if (runId) {
        const exists = get().sessions.some(
          (session) =>
            session.id === sessionId &&
            session.items.some(
              (item) => item.kind === "agent" && item.runId === runId,
            ),
        );
        if (!exists)
          patchItems((items) => [
            ...items,
            {
              kind: "agent",
              id: uid("agent"),
              at: Date.now(),
              agentId: message.agentId ?? "writer",
              status: "thinking",
              text: "",
              tools: [],
              runId,
            },
          ]);
        patchRun(runId, (item) => ({
          ...item,
          status: "thinking",
          model: message.model,
          reasoningLevel: message.reasoning,
        }));
        set({ activeRunId: message.workflowId ?? runId });
      }
      break;
    case "context.injected":
      if (runId && message.manifest)
        patchRun(runId, (item) => ({
          ...item,
          context: readContextManifest(message.manifest),
        }));
      break;
    case "run.text":
      if (runId && message.delta)
        patchRun(runId, (item) => ({
          ...item,
          status: "streaming",
          text: item.text + message.delta,
        }));
      break;
    case "run.stream_retry": {
      // 断流后重发这一轮，撤回已显示的半截文字
      const discarded = Number(message.discardedText);
      if (runId && Number.isSafeInteger(discarded) && discarded > 0)
        patchRun(runId, (item) => ({
          ...item,
          text: item.text.slice(0, -discarded),
        }));
      break;
    }
    case "run.context_compacted":
      patchItems((items) => [
        ...items,
        {
          kind: "notice",
          id: uid("compacted"),
          at: Date.now(),
          ...contextCompactedNotice(message),
        },
      ]);
      break;
    case "run.tool_execution_start":
      if (runId) {
        const step: ToolStep = {
          id: message.toolCallId ?? uid("t"),
          name: message.tool ?? "tool",
          label: toolLabel(message.tool ?? "tool"),
          status: "running",
          target: toolTarget(message.args),
        };
        // 审批恢复后会以同一编号重新开始，不重复列出
        patchRun(runId, (item) => ({
          ...item,
          tools: item.tools.some((tool) => tool.id === step.id)
            ? item.tools.map((tool) => (tool.id === step.id ? step : tool))
            : [...item.tools, step],
        }));
      }
      break;
    case "run.reasoning_delta":
      if (runId && message.delta)
        patchRun(runId, (item) => ({
          ...item,
          reasoning: `${item.reasoning ?? ""}${message.delta}`,
          reasoningOpen: true,
        }));
      break;
    case "run.usage":
      if (runId && message.usage)
        patchRun(runId, (item) => ({
          ...item,
          usage: addRunUsage(item.usage, message.usage!),
        }));
      break;
    case "run.tool_execution_end":
      if (runId) {
        patchRun(runId, (item) => {
          const index = item.tools.findLastIndex(
            (tool) =>
              tool.status === "running" &&
              (message.toolCallId
                ? tool.id === message.toolCallId
                : tool.name === message.tool),
          );
          if (index < 0) return item;
          return {
            ...item,
            tools: item.tools.map((tool, i) =>
              i === index
                ? { ...tool, status: message.ok === false ? "error" : "done" }
                : tool,
            ),
          };
        });
      }
      break;
    case "run.finished":
      if (runId) {
        patchRun(runId, (item) => ({
          ...item,
          status: "done",
          text: item.text || message.text || "",
          // 收尾事件只带最后一次请求的用量，已有累计时不能覆盖
          usage:
            item.usage ??
            (message.usage ? addRunUsage(undefined, message.usage) : undefined),
        }));
        if (get().activeRunId === runId)
          set({ activeRunId: message.workflowId ?? null });
      }
      break;
    case "run.aborted":
      if (runId) {
        patchRun(runId, (item) => ({ ...item, status: "aborted" }));
        if (get().activeRunId === runId) set({ activeRunId: null });
      }
      break;
    case "run.interrupted":
      if (runId) {
        patchRun(runId, (item) => ({ ...item, status: "interrupted" }));
        if (get().activeRunId === runId) set({ activeRunId: null });
      }
      break;
    case "run.waiting_approval":
      if (runId) {
        patchRun(runId, (item) => ({
          ...item,
          status: "waiting_approval",
        }));
      }
      break;
    case "permission.denied":
      patchItems((items) => [
        ...items,
        {
          kind: "notice",
          id: uid("permission"),
          at: Date.now(),
          tone: "warn",
          text:
            typeof message.reason === "string"
              ? m("权限被拒：{reason}", { reason: message.reason })
              : m("权限被拒：该工具或路径不在Agent授权范围内。"),
        },
      ]);
      break;
    default:
      return false;
  }
  return true;
}
