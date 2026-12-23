import { describe, expect, it } from "vitest";
import { parseContextWindow } from "../../lib/models";
import {
  catalogEntryToInput,
  contextProblem,
  EMPTY_ROW,
  mergeRemoteRows,
  type ModelRow,
  remoteModelToInput,
  rowToInputModel,
  settleDetection,
  toRows,
  withRowContext,
  withRowId,
} from "./model-draft";
import type { ContextSource, ProviderModelItem, RemoteModel } from "./types";

const model = (
  overrides: Partial<ProviderModelItem> = {},
): ProviderModelItem => ({
  id: "vision-model",
  label: "vision-model",
  contextWindow: 128000,
  supportsReasoning: false,
  pricing: {
    inputUsdPerMillion: 0,
    outputUsdPerMillion: 0,
    cacheReadUsdPerMillion: 0,
  },
  ...overrides,
});

describe("模型图片输入能力映射", () => {
  it("表单行保存时按自动/支持/仅文本映射 supportsImages", () => {
    expect(EMPTY_ROW.vision).toBe("auto");
    expect(rowToInputModel({ ...EMPTY_ROW, id: "auto" })).not.toHaveProperty(
      "supportsImages",
    );
    expect(
      rowToInputModel({ ...EMPTY_ROW, id: "yes", vision: "yes" })
        .supportsImages,
    ).toBe(true);
    expect(
      rowToInputModel({ ...EMPTY_ROW, id: "no", vision: "no" }).supportsImages,
    ).toBe(false);
  });

  it("目录模型还原为表单行时保留三态", () => {
    const rows = toRows([
      model({ id: "a", supportsImages: true }),
      model({ id: "b", supportsImages: false }),
      model({ id: "c" }),
    ]);
    expect(rows.map((row) => row.vision)).toEqual(["yes", "no", "auto"]);
  });

  it("重新提交目录模型时不丢失已声明的 supportsImages", () => {
    expect(catalogEntryToInput(model({ supportsImages: true }))).toMatchObject({
      supportsImages: true,
    });
    expect(catalogEntryToInput(model({ supportsImages: false }))).toMatchObject(
      { supportsImages: false },
    );
    expect(catalogEntryToInput(model())).not.toHaveProperty("supportsImages");
  });
});

describe("上下文长度草稿", () => {
  it.each([
    ["200000", 200000],
    ["200,000", 200000],
    ["200K", 200000],
    ["1M", 1000000],
    ["1.5m", 1500000],
    [" 1.1 M ", 1100000],
    ["100000000", 100000000],
  ])("解析 %s", (text, expected) => {
    expect(parseContextWindow(text)).toBe(expected);
  });

  it.each(["", "abc", "0", "-1", "1.5", "200KB", "101M", "1e5", "20,00"])(
    "拒绝 %s",
    (text) => {
      expect(parseContextWindow(text)).toBeUndefined();
    },
  );

  it("无效输入不会变成默认值，保存前点名", () => {
    const row = withRowContext({ ...EMPTY_ROW, id: "m" }, "很大");
    expect(rowToInputModel(row).contextWindow).toBeNaN();
    expect(contextProblem([row])).toContain("m的上下文长度无效");
    expect(contextProblem([{ ...EMPTY_ROW, id: "m" }])).toBe("");
    expect(rowToInputModel({ ...EMPTY_ROW, id: "m" })).not.toHaveProperty(
      "contextWindow",
    );
  });

  it.each<ContextSource>(["user", "remote", "catalog", "probe", "default"])(
    "已保存模型往返后来源仍是 %s",
    (contextWindowSource) => {
      const saved = model({ contextWindowSource });
      const expected = { contextWindow: 128000, contextWindowSource };
      expect(toRows([saved]).map(rowToInputModel)[0]).toMatchObject(expected);
      expect(catalogEntryToInput(saved)).toMatchObject(expected);
    },
  );

  it("接口模型的上下文来源不受价格来源影响", () => {
    const remote: RemoteModel = {
      id: "m",
      label: "m",
      reasoning: false,
      contextWindow: 200000,
      contextWindowSource: "catalog",
      inputUsdPerMillion: 1,
      source: "remote",
    };
    expect(remoteModelToInput(remote).contextWindowSource).toBe("catalog");
    expect(mergeRemoteRows([], [remote]).map(rowToInputModel)[0]).toMatchObject(
      { contextWindow: 200000, contextWindowSource: "catalog" },
    );
  });

  const pending = (row: Partial<ModelRow>): ModelRow => ({
    ...EMPTY_ROW,
    id: "m",
    detection: { token: 1, status: "pending" },
    ...row,
  });
  const found = { contextWindow: 65536, source: "probe" as const };

  it("检测结果按令牌写回，删行移位也不会写错", () => {
    const rows = [{ ...EMPTY_ROW, id: "other" }, pending({})];
    const [row] = settleDetection(rows.slice(1), 1, found);
    expect(row).toMatchObject({ contextWindow: "65536" });
    expect(row).not.toHaveProperty("detection");
    expect(rowToInputModel(row!).contextWindowSource).toBe("probe");
    expect(settleDetection(rows, 1, found)[0]).toEqual(rows[0]);
  });

  it("晚到的结果不覆盖手动输入，清空后也不会突然填入", () => {
    const typed = withRowContext(pending({}), "32K");
    expect(settleDetection([typed], 1, found)).toEqual([typed]);
    expect(rowToInputModel(typed)).toMatchObject({
      contextWindow: 32000,
      contextWindowSource: "user",
    });
    const cleared = withRowContext(typed, "");
    expect(settleDetection([cleared], 1, found)[0]?.contextWindow).toBe("");
  });

  it("改 ID 后过期结果被丢弃：检测值清空，手动值保留", () => {
    const renamed = withRowId(pending({}), "m2");
    expect(settleDetection([renamed], 1, found)).toEqual([renamed]);
    expect(
      withRowId(pending({ contextWindow: "9", contextSource: "remote" }), "m2"),
    ).toMatchObject({ id: "m2", contextWindow: "" });
    expect(
      withRowId(pending({ contextWindow: "9", contextSource: "user" }), "m2"),
    ).toMatchObject({ contextWindow: "9", contextSource: "user" });
  });

  it("没检测到时留下提示，地址已变时只结束等待", () => {
    expect(
      settleDetection([pending({})], 1, { message: "原因" })[0],
    ).toMatchObject({
      contextWindow: "",
      detection: { status: "missing", message: "原因" },
    });
    expect(settleDetection([pending({})], 1)[0]).not.toHaveProperty(
      "detection",
    );
  });
});
