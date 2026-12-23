import { readFile } from "node:fs/promises";
import type { Model } from "@earendil-works/pi-ai";
import type { Api } from "@earendil-works/pi-ai";
import { sanitizeApprovalEdits } from "@wordhub/contracts";
import { safeProjectTarget, timestamp } from "@wordhub/store";
import type { ModelRef } from "../types.js";
import { sliceHead } from "../context/builder.js";
import { contextLimits } from "../context/window.js";
import { biblePath } from "../tools/bible-path.js";
import { editFile, type EditToolInput } from "../tools/edits.js";
import {
  BIBLE_WRITE_TOOLS,
  PermissionDeniedError,
} from "../tools/permissions.js";
import { PiAgentHost } from "../host/pi-agent-host.js";
import type { HostState, RunHostDeps } from "./run-types.js";

/** 写入事件的要点长度上限。 */
const SUMMARY_MAX_CHARS = 20_000;

export function createRunHost(
  deps: RunHostDeps,
  state: HostState,
  activeModel: Model<Api>,
  activeRef: ModelRef,
) {
  return new PiAgentHost({
    redactError: deps.redactError,
    models: deps.runtimeModels,
    streamFn: deps.streamFn,
    model: activeModel,
    reasoning: activeRef.reasoning,
    systemPrompt: deps.systemPrompt,
    tools: [
      ...deps.configuredTools,
      ...(deps.request.toolRoundTrip ? [deps.echoTool] : []),
    ],
    maxTurns: deps.definition?.maxTurns ?? 20,
    ...(activeModel.contextWindow > 0
      ? {
          compaction: {
            contextWindow: activeModel.contextWindow,
            ...contextLimits({
              contextWindow: activeModel.contextWindow,
              maxOutputTokens: activeModel.maxTokens,
            }),
          },
        }
      : {}),
    onCheckpoint: async (messages) => {
      state.activeModelForSnapshot = {
        provider: activeModel.provider,
        id: activeModel.id,
      };
      state.activeRefForSnapshot = activeRef;
      deps.saveSnapshot(messages);
    },
    beforeToolCall: async ({ toolCall, args, context: agentContext }) => {
      if (toolCall.name === "wordhub_echo" || !deps.definition)
        return undefined;
      const relativePath =
        args &&
        typeof args === "object" &&
        "path" in args &&
        typeof args.path === "string"
          ? args.path
          : undefined;
      try {
        deps.guard.assert(deps.definition, toolCall.name, relativePath);
      } catch (error) {
        const reason =
          error instanceof PermissionDeniedError
            ? error.message
            : "工具未获授权：" + toolCall.name;
        deps.appendRunEvent(
          deps.store,
          deps.request,
          "permission.denied",
          {
            type: "agent",
            id: deps.agentId,
            agentVersion: deps.definition.version,
          },
          { tool: toolCall.name, path: relativePath, reason },
        );
        return { block: true, reason };
      }
      if (!deps.guard.requiresApproval(deps.definition, toolCall.name))
        return undefined;
      const restored = deps.restoredApprovals.get(deps.request.runId);
      if (restored !== undefined) {
        deps.restoredApprovals.delete(deps.request.runId);
        deps.store.resumeRun(deps.request.runId);
        if (!restored) {
          deps.appendRunEvent(
            deps.store,
            deps.request,
            "approval.rejected",
            { type: "user", id: "user" },
            { tool: toolCall.name, restored: true, reason: "用户拒绝" },
          );
          return {
            block: true,
            reason: "用户拒绝了这次写入，请向用户解释并给出下一步建议。",
          };
        }
        deps.appendRunEvent(
          deps.store,
          deps.request,
          "approval.granted",
          { type: "user", id: "user" },
          { tool: toolCall.name, restored: true },
        );
        return undefined;
      }
      const preview =
        args && typeof args === "object"
          ? (args as Record<string, unknown>)
          : {};
      const targetPath =
        BIBLE_WRITE_TOOLS.has(toolCall.name) && relativePath
          ? biblePath(relativePath)
          : relativePath?.replace(/^\.wordhub[\\/]/u, "");
      const displayPath = targetPath?.replace(/^\.wordhub\//u, "");
      let edited: string | undefined;
      if (toolCall.name.endsWith(".edit") && targetPath) {
        try {
          const input = args as EditToolInput;
          edited = (
            await editFile(deps.request.projectPath!, targetPath, input)
          ).content;
        } catch (error) {
          // 套用不上的修改直接退回给模型，不拿注定失败的写入去打扰作者
          return {
            block: true,
            reason: error instanceof Error ? error.message : String(error),
          };
        }
      }
      const body =
        edited ?? (typeof preview.content === "string" ? preview.content : "");
      let diff: { addedLines: number; removedLines: number } | undefined;
      if (targetPath && (body || edited !== undefined)) {
        try {
          const target = await safeProjectTarget(
            deps.request.projectPath!,
            targetPath,
            true,
          );
          const previous = await readFile(target, "utf8").catch(() => "");
          const oldLines = previous ? previous.split(/\r?\n/u).length : 0;
          const newLines = body ? body.split(/\r?\n/u).length : 0;
          diff = {
            addedLines: Math.max(0, newLines - oldLines),
            removedLines: Math.max(0, oldLines - newLines),
          };
        } catch {
          diff = undefined;
        }
      }
      const waiter = new Promise<boolean>((resolve) => {
        deps.pendingApprovals.set(deps.request.runId, {
          toolCallId: "",
          toolName: toolCall.name,
          args,
          resolve,
        });
      });
      deps.saveSnapshot(agentContext.messages, [
        { id: toolCall.id, name: toolCall.name, args },
      ]);
      deps.appendRunEvent(
        deps.store,
        deps.request,
        "approval.requested",
        {
          type: "agent",
          id: deps.agentId,
          agentVersion: deps.definition.version,
        },
        {
          tool: toolCall.name,
          path: displayPath,
          ...(edited === undefined
            ? {
                contentPreview: body.slice(0, 1000),
                contentLength: body.length,
              }
            : { edits: sanitizeApprovalEdits(preview.edits) }),
          diff,
          argsSummary: Object.keys(preview),
        },
      );
      deps.store.finishRun(deps.request.runId, "waiting_approval");
      deps.appendRunEvent(
        deps.store,
        deps.request,
        "run.waiting_approval",
        {
          type: "agent",
          id: deps.agentId,
          agentVersion: deps.definition.version,
        },
        { model: activeModel.id },
      );
      const runContext = deps.runContexts.get(deps.request.runId);
      if (runContext) runContext.waitingApproval = true;
      const approved = await waiter;
      deps.pendingApprovals.delete(deps.request.runId);
      if (runContext?.cancelled) return { block: true, reason: "运行已取消" };
      if (!approved) {
        deps.appendRunEvent(
          deps.store,
          deps.request,
          "approval.rejected",
          { type: "user", id: "user" },
          { tool: toolCall.name, reason: "用户拒绝" },
        );
        deps.store.resumeRun(deps.request.runId);
        if (runContext) runContext.waitingApproval = false;
        return {
          block: true,
          reason: "用户拒绝了这次写入，请向用户解释并给出下一步建议。",
        };
      }
      deps.store.resumeRun(deps.request.runId);
      if (runContext) runContext.waitingApproval = false;
      deps.appendRunEvent(
        deps.store,
        deps.request,
        "approval.granted",
        { type: "user", id: "user" },
        { tool: toolCall.name },
      );
      return undefined;
    },
    emit: async (event) => {
      if (event.type === "text_delta") {
        state.text += event.delta;
        deps.appendRunEvent(
          deps.store,
          deps.request,
          "run.text_delta",
          {
            type: "agent",
            id: deps.agentId,
            agentVersion: deps.definition?.version,
          },
          { delta: event.delta },
        );
      }
      if (event.type === "stream_retry") {
        if (event.discardedText > 0)
          state.text = state.text.slice(0, -event.discardedText);
        deps.appendRunEvent(
          deps.store,
          deps.request,
          "run.stream_retry",
          { type: "system", id: "worker" },
          {
            attempt: event.attempt,
            reason: event.reason,
            discardedText: event.discardedText,
          },
        );
      }
      if (event.type === "context_compacted")
        deps.appendRunEvent(
          deps.store,
          deps.request,
          "run.context_compacted",
          { type: "system", id: "worker" },
          {
            reason: event.reason,
            method: event.method,
            beforeTokens: event.beforeTokens,
            afterTokens: event.afterTokens,
            summary: sliceHead(
              deps.redactError(event.summary),
              SUMMARY_MAX_CHARS,
            ),
          },
        );
      if (event.type === "reasoning_delta")
        deps.post({
          type: "run.reasoning_delta",
          runId: deps.request.runId,
          delta: event.delta,
        });
      if (event.type === "tool_started") {
        state.hasSideEffects = true;
        deps.appendRunEvent(
          deps.store,
          deps.request,
          "run.tool_started",
          {
            type: "agent",
            id: deps.agentId,
            agentVersion: deps.definition?.version,
          },
          {
            tool: event.toolName,
            toolCallId: event.toolCallId,
            args: event.args,
          },
        );
      }
      if (event.type === "tool_finished") {
        if (
          (event.toolName === "doc.write" ||
            event.toolName === "latex.write" ||
            event.toolName === "latex.edit") &&
          event.ok
        )
          state.hasCommittedWrite = true;
        deps.appendRunEvent(
          deps.store,
          deps.request,
          "run.tool_finished",
          {
            type: "agent",
            id: deps.agentId,
            agentVersion: deps.definition?.version,
          },
          {
            tool: event.toolName,
            toolCallId: event.toolCallId,
            ok: event.ok,
          },
        );
      }
      if (event.type === "usage") {
        const usage = event.usage;
        state.lastUsage = usage;
        deps.store.recordUsage({
          runId: deps.request.runId,
          model: activeModel.id,
          inputTokens: usage.input,
          outputTokens: usage.output,
          costUsd: usage.cost.total,
          createdAt: timestamp(),
        });
        deps.appendRunEvent(
          deps.store,
          deps.request,
          "run.usage",
          { type: "system", id: "usage" },
          {
            inputTokens: usage.input,
            outputTokens: usage.output,
            reasoningTokens: usage.reasoning,
            costUsd: usage.cost.total,
            usage,
          },
        );
      }
    },
  });
}
