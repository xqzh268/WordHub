import type { Ctx } from "./context";
import type { RunMessage } from "./messages";
import type { ChatItem } from "./types";
import { uid } from "./util";

/** 处理本组消息；识别并处理返回 true，否则返回 false 交给下一组。 */
export function handleIntake(
  { get, patchItems }: Ctx,
  message: RunMessage,
): boolean {
  switch (message.type) {
    case "intake.question":
      if (message.intakeId && message.questionId && message.key) {
        patchItems(get().activeSessionId, (items) => {
          const existing = items.find(
            (item): item is Extract<ChatItem, { kind: "question" }> =>
              item.kind === "question" &&
              item.questionId === message.questionId,
          );
          const next: Extract<ChatItem, { kind: "question" }> = {
            kind: "question",
            id: message.questionId!,
            at: Date.now(),
            intakeId: message.intakeId!,
            questionId: message.questionId!,
            key: message.key!,
            level: message.level === 1 ? 1 : 2,
            prompt: message.prompt ?? "请补充纲领信息。",
            required: message.required !== false,
            options: Array.isArray(message.options) ? message.options : [],
            ...(existing?.value !== undefined ? { value: existing.value } : {}),
            resolved: existing?.resolved ?? false,
          };
          if (existing)
            return items.map((item) => (item.id === existing.id ? next : item));
          return [...items, next];
        });
      }
      break;
    case "intake.answer":
      if (message.questionId)
        patchItems(get().activeSessionId, (items) =>
          items.map((item) =>
            item.kind === "question" && item.questionId === message.questionId
              ? { ...item, value: message.value ?? "", resolved: true }
              : item,
          ),
        );
      break;
    case "intake.reset":
      if (
        message.intakeId &&
        (message.fromKey ?? message.key ?? message.resetKeys?.length)
      )
        patchItems(get().activeSessionId, (items) =>
          items.map((item) => {
            const order = [
              "premise",
              "protagonist",
              "conflict",
              "world",
              "viewpointTone",
              "theme",
              "audience",
              "chapterCount",
              "mustInclude",
              "forbidden",
              "confirm",
            ];
            const resetSet = Array.isArray(message.resetKeys)
              ? new Set(message.resetKeys)
              : undefined;
            const targetKey = message.fromKey ?? message.key;
            const fromIndex = targetKey ? order.indexOf(targetKey) : -1;
            const shouldReset = resetSet
              ? resetSet.has(item.kind === "question" ? item.key : "")
              : fromIndex >= 0 &&
                order.indexOf(item.kind === "question" ? item.key : "") >=
                  fromIndex;
            return item.kind === "question" &&
              item.intakeId === message.intakeId &&
              shouldReset
              ? { ...item, value: undefined, resolved: false }
              : item;
          }),
        );
      break;
    case "intake.confirmed":
      if (message.intakeId)
        patchItems(get().activeSessionId, (items) =>
          items.map((item) =>
            item.kind === "question" && item.intakeId === message.intakeId
              ? { ...item, resolved: true }
              : item,
          ),
        );
      break;
    case "intake.artifacts.created": {
      const isAcademic =
        get().project.kind === "academic" ||
        (Array.isArray(message.paths) &&
          message.paths.some((p) => p.includes("terminology.md")));
      patchItems(get().activeSessionId, (items) => [
        ...items,
        {
          kind: "notice",
          id: uid("intake-artifacts"),
          at: Date.now(),
          text: isAcademic
            ? "纲领已确认，大纲、研究设定、术语与符号表、写作规范和写作计划已写入项目。"
            : "纲领已确认，人物档案、大纲、设定词典、文风基准和写作计划已写入项目。",
        },
      ]);
      break;
    }
    case "editor.check": {
      const metrics = message.metrics ?? {};
      const violations = Array.isArray(message.violations)
        ? message.violations.flatMap((item) =>
            typeof item.message === "string" ? [item.message] : [],
          )
        : [];
      patchItems(get().activeSessionId, (items) => [
        ...items,
        {
          kind: "notice",
          id: uid("editor-check"),
          at: Date.now(),
          text:
            message.ok === true
              ? `编辑检查通过：${Number(metrics.wordCount ?? 0)}字，对话占比${(Number(metrics.dialogueRatio ?? 0) * 100).toFixed(1)}%。`
              : `编辑检查发现${violations.length}项：${violations.join("；")}`,
          ...(message.ok === true ? {} : { tone: "warn" as const }),
        },
      ]);
      break;
    }
    case "intake.draft.started":
    case "intake.draft.failed":
    case "intake.draft.ready":
      if (message.intakeId) {
        const intakeId = message.intakeId;
        const id = `draft_${intakeId}`;
        patchItems(get().activeSessionId, (items) => {
          const existing = items.find(
            (item): item is Extract<ChatItem, { kind: "draft" }> =>
              item.kind === "draft" && item.id === id,
          );
          const base: Extract<ChatItem, { kind: "draft" }> = existing ?? {
            kind: "draft",
            id,
            at: Date.now(),
            intakeId,
            status: "generating",
            documents: [],
          };
          let next = base;
          if (message.type === "intake.draft.started")
            next = {
              ...base,
              status: "generating",
              documents: [],
              error: undefined,
            };
          else if (message.type === "intake.draft.failed")
            next = { ...base, error: message.error ?? "未知错误" };
          else {
            const docs = message.documents ?? {};
            const isAcademicDraft = Object.hasOwn(docs, "terminology.md");
            const titles: Record<string, string> = isAcademicDraft
              ? {
                  "outline.md": "大纲",
                  "setting.md": "研究设定",
                  "terminology.md": "术语与符号表",
                  "evidence-ledger.md": "论断与证据台账",
                  "style.md": "写作规范",
                }
              : {
                  "outline.md": "大纲",
                  "characters.md": "人物档案",
                  "setting.md": "设定词典",
                  "style.md": "文风基准",
                };
            next = {
              ...base,
              status: "ready",
              source: message.source === "model" ? "model" : "template",
              model: message.model,
              error: message.error ?? base.error,
              documents: Object.entries(docs).map(([file, content]) => ({
                file,
                title: titles[file] ?? file,
                content,
              })),
            };
          }
          return existing
            ? items.map((item) => (item.id === id ? next : item))
            : [...items, next];
        });
      }
      break;
    default:
      return false;
  }
  return true;
}
