import { describe, expect, it } from "vitest";
import {
  catalogEntryToInput,
  EMPTY_ROW,
  rowToInputModel,
  toRows,
} from "./model-draft";
import type { ProviderModelItem } from "./types";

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
