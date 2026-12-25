import { parseContextWindow } from "../../lib/models";
import type {
  ContextDetection,
  ContextSource,
  CustomInput,
  ProviderModelItem,
  RemoteModel,
} from "./types";
import { m, t } from "../../../i18n";

export { catalogEntryToInput } from "../../../shared/model-input";

/** 思考档位从低到高；“最高档”决定该模型可选的思考强度范围。 */
const THINK_LEVELS = [
  "minimal",
  "low",
  "medium",
  "high",
  "xhigh",
  "max",
] as const;
type ThinkLevel = (typeof THINK_LEVELS)[number];
/** none=不支持思考；auto=沿用Pi目录同名模型的档位，匹配不到则到high。 */
export type ThinkSetting = "none" | "auto" | ThinkLevel;
export type VisionSetting = "auto" | "yes" | "no";
export const VISION_LABELS: Record<VisionSetting, string> = {
  auto: m("图片输入：自动"),
  yes: m("支持图片输入"),
  no: m("仅文本"),
};

export const CONTEXT_SOURCE_LABELS: Record<ContextSource, string> = {
  user: m("手动填写"),
  remote: m("接口提供"),
  catalog: m("目录匹配"),
  probe: m("探测得到"),
  default: m("默认值，未检测到"),
};

export type ModelRow = {
  id: string;
  label: string;
  contextWindow: string;
  contextSource?: ContextSource;
  /** 本行最近一次检测；token 对不上的结果已过期，直接丢弃。 */
  detection?: {
    token: number;
    status: "pending" | "missing";
    message?: string;
  };
  maxOutput: string;
  input: string;
  output: string;
  think: ThinkSetting;
  vision: VisionSetting;
};
export const EMPTY_ROW: ModelRow = {
  id: "",
  label: "",
  contextWindow: "",
  maxOutput: "",
  input: "",
  output: "",
  think: "none",
  vision: "auto",
};
const isBlankRow = (row: ModelRow) => !row.id.trim() && !row.label.trim();

/** 空白视为未填；非数字会变成 NaN，由后端校验报错，不静默当成 0。 */
const optionalNumber = (text: string): number | undefined =>
  text.trim() === "" ? undefined : Number(text);

export const contextInvalid = (text: string): boolean =>
  text.trim() !== "" && parseContextWindow(text) === undefined;

/** 改了模型 ID：旧 ID 检测到的上下文不再适用，用户自己填的保留。 */
export function withRowId(row: ModelRow, id: string): ModelRow {
  if (id.trim() === row.id.trim()) return { ...row, id };
  const { detection: _expired, contextSource, ...rest } = row;
  return !contextSource || contextSource === "user"
    ? { ...rest, id, ...(contextSource ? { contextSource } : {}) }
    : { ...rest, id, contextWindow: "" };
}

/** 用户改动上下文：来源变为手动，进行中的检测作废。 */
export function withRowContext(row: ModelRow, text: string): ModelRow {
  const { detection: _expired, contextSource: _old, ...rest } = row;
  return {
    ...rest,
    contextWindow: text,
    ...(text.trim() ? { contextSource: "user" as const } : {}),
  };
}

/** 把检测结果写回发起检测的那一行；result 省略表示结果已过期，只结束等待。 */
export function settleDetection(
  rows: ModelRow[],
  token: number,
  result?: ContextDetection,
): ModelRow[] {
  return rows.map((row) => {
    if (row.detection?.token !== token) return row;
    const { detection: _done, ...rest } = row;
    if (!result) return rest;
    return result.contextWindow
      ? {
          ...rest,
          contextWindow: String(result.contextWindow),
          contextSource: result.source,
        }
      : {
          ...rest,
          detection: { token, status: "missing", message: result.message },
        };
  });
}

/** 第一个上下文填写无效的模型，用于保存前提示。 */
export function contextProblem(rows: ModelRow[]): string {
  const row = rows.find((item) => contextInvalid(item.contextWindow));
  return row
    ? t("{id}的上下文长度无效，请改正后再保存", {
        id: row.id.trim() || t("未命名模型"),
      })
    : "";
}

export function rowToInputModel(row: ModelRow): CustomInput["models"][number] {
  return {
    id: row.id.trim(),
    label: row.label.trim() || undefined,
    reasoning: row.think !== "none",
    reasoningLevels:
      row.think === "none" || row.think === "auto"
        ? undefined
        : [...THINK_LEVELS.slice(0, THINK_LEVELS.indexOf(row.think) + 1)],
    ...(row.contextWindow.trim()
      ? {
          contextWindow: parseContextWindow(row.contextWindow) ?? Number.NaN,
          contextWindowSource: row.contextSource ?? ("user" as const),
        }
      : {}),
    maxOutputTokens: optionalNumber(row.maxOutput),
    inputUsdPerMillion: optionalNumber(row.input),
    outputUsdPerMillion: optionalNumber(row.output),
    ...(row.vision === "auto" ? {} : { supportsImages: row.vision === "yes" }),
  };
}

export function toInputModels(rows: ModelRow[]): CustomInput["models"] {
  return rows.filter((row) => !isBlankRow(row)).map(rowToInputModel);
}

/** 将远程拉取的模型转为输入对象，仅回填接口返回的价格（目录同名价格交给后端匹配）。 */
export function remoteModelToInput(
  model: RemoteModel,
): CustomInput["models"][number] {
  const fromRemote = model.source === "remote";
  return {
    id: model.id,
    ...(model.label && model.label !== model.id ? { label: model.label } : {}),
    ...(model.contextWindow
      ? {
          contextWindow: model.contextWindow,
          contextWindowSource: model.contextWindowSource,
        }
      : {}),
    ...(model.maxOutputTokens
      ? { maxOutputTokens: model.maxOutputTokens }
      : {}),
    reasoning: model.reasoning,
    ...(model.reasoning && model.supportedReasoning?.length
      ? {
          reasoningLevels: model.supportedReasoning.filter(
            (level): level is ThinkLevel => level !== "off",
          ),
        }
      : {}),
    ...(fromRemote && model.inputUsdPerMillion !== undefined
      ? { inputUsdPerMillion: model.inputUsdPerMillion }
      : {}),
    ...(fromRemote && model.outputUsdPerMillion !== undefined
      ? { outputUsdPerMillion: model.outputUsdPerMillion }
      : {}),
    ...(fromRemote && model.cacheReadUsdPerMillion !== undefined
      ? { cacheReadUsdPerMillion: model.cacheReadUsdPerMillion }
      : {}),
  };
}

/** 编辑时把已保存的模型还原成表单行；来自目录的价格不回填，保存时会再次匹配目录。 */
export function toRows(models: ProviderModelItem[]): ModelRow[] {
  return models.map((model) => ({
    id: model.id,
    label: model.label === model.id ? "" : model.label,
    contextWindow: String(model.contextWindow),
    contextSource: model.contextWindowSource,
    maxOutput: model.maxOutputTokens ? String(model.maxOutputTokens) : "",
    input:
      model.pricingSource === "user"
        ? String(model.pricing.inputUsdPerMillion)
        : "",
    output:
      model.pricingSource === "user"
        ? String(model.pricing.outputUsdPerMillion)
        : "",
    think: !model.supportsReasoning
      ? "none"
      : highestLevel(model.supportedReasoning),
    vision:
      model.supportsImages === true
        ? "yes"
        : model.supportsImages === false
          ? "no"
          : "auto",
  }));
}

/**
 * 档位是从 minimal 起连续的一段时，记成“最高某档”；否则（如 DeepSeek 的 off/low/high/max）
 * 记成“自动”，保存时由后端沿用目录里的准确档位，不凭空补出服务商不支持的档。
 */
function highestLevel(levels?: string[]): ThinkSetting {
  const found = [...THINK_LEVELS]
    .reverse()
    .find((level) => levels?.includes(level));
  if (!found) return "auto";
  const expected = THINK_LEVELS.slice(0, THINK_LEVELS.indexOf(found) + 1);
  const actual = (levels ?? []).filter((level) => level !== "off");
  return actual.length === expected.length &&
    expected.every((level) => actual.includes(level))
    ? found
    : "auto";
}

/** 接口返回的模型转成表单行；只回填接口给出的价格，目录同名价格保存时自动匹配。 */
function remoteRow(model: RemoteModel): ModelRow {
  const fromRemote = model.source === "remote";
  return {
    id: model.id,
    label: model.label === model.id ? "" : model.label,
    contextWindow: model.contextWindow ? String(model.contextWindow) : "",
    contextSource: model.contextWindowSource,
    maxOutput: model.maxOutputTokens ? String(model.maxOutputTokens) : "",
    input:
      fromRemote && model.inputUsdPerMillion !== undefined
        ? String(model.inputUsdPerMillion)
        : "",
    output:
      fromRemote && model.outputUsdPerMillion !== undefined
        ? String(model.outputUsdPerMillion)
        : "",
    think: !model.reasoning
      ? "none"
      : model.supportedReasoning
        ? highestLevel(model.supportedReasoning)
        : "auto",
    vision: "auto",
  };
}

export function mergeRemoteRows(
  rows: ModelRow[],
  picked: RemoteModel[],
): ModelRow[] {
  const kept = rows.filter((row) => !isBlankRow(row));
  const existing = new Set(kept.map((row) => row.id.trim()));
  const added = picked
    .filter((model) => !existing.has(model.id))
    .map(remoteRow);
  const models = [...kept, ...added];
  return models.length ? models : [{ ...EMPTY_ROW }];
}
