import {
  chapterLengthId,
  chapterLengthNotice,
  latexCheckedNotice,
  ledgerCheckedNotice,
} from "@wordhub/contracts";
import type { Ctx } from "./context";
import type { RunMessage } from "./messages";
import type { ChatItem } from "./types";
import { taskLabel } from "../lib/agents";
import { uid } from "./util";
import { m } from "../../i18n";

/** 处理本组消息；识别并处理返回 true，否则返回 false 交给下一组。 */
export function handleWorkflow(
  { set, get, patchItems, patchRun }: Ctx,
  message: RunMessage,
): boolean {
  const runId = message.runId;
  switch (message.type) {
    case "workflow.started":
      if (runId) set({ activeRunId: runId });
      patchItems((items) => [
        // 发送时放的“正在构思”占位气泡属于父运行；工作流由各节点任务承担，不再需要它。
        ...items.filter(
          (item) =>
            !(
              item.kind === "agent" &&
              item.runId === runId &&
              item.status === "thinking" &&
              !item.text &&
              item.tools.length === 0
            ),
        ),
        {
          kind: "notice",
          id: uid("workflow"),
          at: Date.now(),
          text: m("{label}已启动 · 预估{cost}美元", {
            label: message.label ?? m("工作流"),
            cost: Number(
              (message.estimate as { costUsd?: number } | undefined)?.costUsd ??
                0,
            ).toFixed(4),
          }),
        },
      ]);
      break;
    case "workflow.finished":
      if (runId && get().activeRunId === runId) set({ activeRunId: null });
      patchItems((items) => [
        ...items,
        {
          kind: "notice",
          id: uid("workflow-done"),
          at: Date.now(),
          text: m("工作流已完成"),
        },
      ]);
      break;
    case "workflow.failed":
      if (runId && get().activeRunId === runId) set({ activeRunId: null });
      patchItems((items) => [
        ...items,
        {
          kind: "notice",
          id: uid("workflow-failed"),
          at: Date.now(),
          text: m("工作流未完成，请查看失败节点和质询卡。"),
          tone: "warn",
        },
      ]);
      break;
    case "workflow.cancelled":
      if (runId && get().activeRunId === runId) set({ activeRunId: null });
      patchItems((items) => [
        ...items,
        {
          kind: "notice",
          id: uid("workflow-cancelled"),
          at: Date.now(),
          text: m("工作流已停止"),
        },
      ]);
      break;
    case "latex.checked":
    case "ledger.checked": {
      const shown =
        message.type === "latex.checked"
          ? latexCheckedNotice(message)
          : ledgerCheckedNotice(message);
      patchItems((items) => [
        ...items,
        { kind: "notice", id: uid("quality"), at: Date.now(), ...shown },
      ]);
      break;
    }
    case "chapter.length_checked": {
      const id = chapterLengthId(runId, message.path);
      patchItems((items) => {
        const index = items.findIndex((item) => item.id === id);
        const notice: ChatItem = {
          kind: "notice",
          id,
          at: items[index]?.at ?? Date.now(),
          ...chapterLengthNotice(message),
        };
        return index < 0 ? [...items, notice] : items.with(index, notice);
      });
      break;
    }
    case "task.created":
    case "task.ready":
    case "task.started":
    case "task.succeeded":
    case "task.failed":
    case "task.blocked": {
      const taskId =
        typeof (message as { taskId?: unknown }).taskId === "string"
          ? (message as { taskId: string }).taskId
          : undefined;
      if (!taskId) break;
      const status =
        message.type === "task.succeeded"
          ? "succeeded"
          : message.type === "task.failed"
            ? "failed"
            : message.type === "task.blocked"
              ? "blocked"
              : message.type === "task.started"
                ? "running"
                : "ready";
      patchItems((items) => {
        const existing = items.find(
          (item): item is Extract<ChatItem, { kind: "task" }> =>
            item.kind === "task" && item.taskId === taskId,
        );
        if (!existing)
          return [
            ...items,
            {
              kind: "task",
              id: uid("task"),
              at: Date.now(),
              taskId,
              label: taskLabel(
                typeof (message as { assignedAgent?: unknown })
                  .assignedAgent === "string"
                  ? (message as { assignedAgent: string }).assignedAgent
                  : undefined,
                typeof (message as { kind?: unknown }).kind === "string"
                  ? (message as { kind: string }).kind
                  : undefined,
              ),
              agentId:
                typeof (message as { assignedAgent?: unknown })
                  .assignedAgent === "string"
                  ? (message as { assignedAgent: string }).assignedAgent
                  : undefined,
              status,
            },
          ];
        return items.map((item) =>
          item.kind === "task" && item.taskId === taskId
            ? { ...item, status }
            : item,
        );
      });
      break;
    }
    case "error":
      if (runId) {
        patchRun(runId, (item) => ({
          ...item,
          status: "error",
          error: message.error ?? m("未知错误"),
        }));
        if (get().activeRunId === runId) set({ activeRunId: null });
      }
      break;
    default:
      return false;
  }
  return true;
}
