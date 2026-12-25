import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

/** 规范见 docs/design/typography.md：字阶、圆角、颜色只在 tokens.css 里定义。 */
const RULES: ReadonlyArray<[string, RegExp, RegExp]> = [
  ["font", /(?<![-\w])font:\s*([^;}]+)/gu, /^(var\(--type-[a-z]+\)|inherit)$/u],
  ["font-family", /font-family:\s*([^;}]+)/gu, /^inherit$/u],
  // 印章里的字随印章大小缩放
  [
    "font-size",
    /font-size:\s*([^;}]+)/gu,
    /^(inherit|calc\(var\(--seal-size\).*)$/u,
  ],
  ["font-weight", /font-weight:\s*([^;}]+)/gu, /^(400|500|600|inherit)$/u],
  ["line-height", /line-height:\s*([^;}]+)/gu, /^(1|inherit)$/u],
  [
    "letter-spacing",
    /letter-spacing:\s*([^;}]+)/gu,
    /^(0|var\(--track-(hero|title)\))$/u,
  ],
  [
    "border-radius",
    /border-radius:\s*([^;}]+)/gu,
    /^((0|50%|999px|inherit|var\(--r-(sm|md|lg)\))\s*)+$/u,
  ],
  ["颜色", /(#[0-9a-f]{3,8})\b/giu, /^$/u],
];

const files = readdirSync(import.meta.dirname).filter(
  (name) =>
    name.endsWith(".css") && !["fonts.css", "tokens.css"].includes(name),
);

describe("样式只用规范里的字阶、圆角与颜色", () => {
  it.each(files)("%s", (name) => {
    const css = readFileSync(path.join(import.meta.dirname, name), "utf8")
      .replace(/\/\*[\s\S]*?\*\//gu, "")
      .replace(/url\([^)]*\)/gu, "")
      .replace(/\s*!important/gu, "");
    const found = RULES.flatMap(([label, pattern, allowed]) =>
      [...css.matchAll(pattern)]
        .map((match) => match[1]!.trim())
        .filter((value) => !allowed.test(value))
        .map((value) => `${label}: ${value}`),
    );
    expect(found).toEqual([]);
  });
});
