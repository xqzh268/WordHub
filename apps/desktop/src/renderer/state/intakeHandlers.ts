import type { Ctx } from "./context";
import type { RunMessage } from "./messages";
import type { ChatItem } from "./types";
import { uid } from "./util";
import { m } from "../../i18n";

/** 处理本组消息；识别并处理返回 true，否则返回 false 交给下一组。 */
export function handleIntake(
  { get, patchItems }: Ctx,
  message: RunMessage,
): boolean {
  switch (message.type) {
    case "intake.question":
      if (message.intakeId && message.questionId && message.key) {
        patchItems((items) => {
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
            prompt: message.prompt ?? m("请补充纲领信息。"),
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
        patchItems((items) =>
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
        patchItems((items) =>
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
        patchItems((items) =>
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
      patchItems((items) => [
        ...items,
        {
          kind: "notice",
          id: uid("intake-artifacts"),
          at: Date.now(),
          text: isAcademic
            ? m(
                "纲领已确认，大纲、研究设定、术语与符号表、写作规范和写作计划已写入项目。",
              )
            : m(
                "纲领已确认，人物档案、大纲、设定词典、文风基准和写作计划已写入项目。",
              ),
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
      patchItems((items) => [
        ...items,
        {
          kind: "notice",
          id: uid("editor-check"),
          at: Date.now(),
          text:
            message.ok === true
              ? m("编辑检查通过：{n}字，对话占比{percent}%。", {
                  n: Number(metrics.wordCount ?? 0),
                  percent: (Number(metrics.dialogueRatio ?? 0) * 100).toFixed(
                    1,
                  ),
                })
              : m("编辑检查发现{n}项：{list}", {
                  n: violations.length,
                  list: violations.join("；"),
                }),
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
        patchItems((items) => {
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
            next = { ...base, error: message.error ?? m("未知错误") };
          else {
            const docs = message.documents ?? {};
            const isAcademicDraft = Object.hasOwn(docs, "terminology.md");
            const titles: Record<string, string> = isAcademicDraft
              ? {
                  "outline.md": m("大纲"),
                  "setting.md": m("研究设定"),
                  "terminology.md": m("术语与符号表"),
                  "evidence-ledger.md": m("论断与证据台账"),
                  "style.md": m("写作规范"),
                }
              : {
                  "outline.md": m("大纲"),
                  "characters.md": m("人物档案"),
                  "setting.md": m("设定词典"),
                  "style.md": m("文风基准"),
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
