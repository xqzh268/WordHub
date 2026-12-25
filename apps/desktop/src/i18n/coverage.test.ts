import { describe, expect, it } from "vitest";
import { collectKeys, scanDesktop } from "../../../../scripts/i18n-keys.mjs";
import type { EnglishTable } from "./core";
import { EN_MESSAGES } from "./en-messages";
import { EN_UI } from "./en-ui";
import { UNTRANSLATED } from "./untranslated";

/**
 * 译文到位后改成 true：每个键都要有英文，没用到的键要删掉。
 * 在那之前只检查已经写了的条目。
 */
const ENGLISH_READY = false;

const HAN = /\p{Script=Han}/u;
const holes = (text: string): string[] =>
  [...new Set(text.match(/\{\w+\}|<\/?\d+>/gu) ?? [])].sort();

/** 占位符与标签要齐；单数形式可以不写数字（“one chapter”）。 */
export function entryProblems(table: EnglishTable): string[] {
  return Object.entries(table).flatMap(([key, entry]) => {
    const forms = typeof entry === "string" ? [entry] : entry;
    const wanted = holes(key);
    return forms.flatMap((form, index) => {
      const found = holes(form);
      const singular = forms.length === 2 && index === 0;
      const missing = wanted.filter(
        (hole) =>
          !found.includes(hole) &&
          !(singular && (hole === "{n}" || /^\{\d+\}$/u.test(hole))),
      );
      const extra = found.filter((hole) => !wanted.includes(hole));
      return [
        ...(missing.length ? [`${key} → 少了 ${missing.join(" ")}`] : []),
        ...(extra.length ? [`${key} → 多了 ${extra.join(" ")}`] : []),
        ...(HAN.test(form) ? [`${key} → 英文里有汉字`] : []),
        ...(form.trim() ? [] : [`${key} → 英文是空的`]),
      ];
    });
  });
}

describe("界面文案", () => {
  const { loose, mismatched } = scanDesktop();

  it("占位符都有同名的参数", () => {
    expect(mismatched).toEqual([]);
  });

  it("给人看的中文都经过 t / m / tm / rich，或在例外清单里", () => {
    const unlisted = loose.filter(
      ({ file, text }) =>
        !UNTRANSLATED.some(
          (item) =>
            item.file === file && (!item.texts || item.texts.includes(text)),
        ),
    );
    expect(unlisted.map(({ at, text }) => `${at} ${text}`)).toEqual([]);
  });

  it("例外清单里没有过时的条目", () => {
    const stale = UNTRANSLATED.flatMap(({ file, texts }) =>
      (texts ?? [undefined]).flatMap((text) =>
        loose.some(
          (item) =>
            item.file === file && (text === undefined || item.text === text),
        )
          ? []
          : [`${file} ${text ?? "整个文件"}`],
      ),
    );
    expect(stale).toEqual([]);
  });
});

describe("英文表", () => {
  const { ui, messages } = collectKeys();
  const tables: Array<[string, EnglishTable, string[]]> = [
    ["en-ui.ts", EN_UI, ui.map(({ key }) => key)],
    ["en-messages.ts", EN_MESSAGES, messages.map(({ key }) => key)],
  ];

  it.each(tables)("%s 的占位符与标签一致，英文里没有汉字", (_name, table) => {
    expect(entryProblems(table)).toEqual([]);
  });

  it.each(tables)("%s 没有多余的键", (_name, table, keys) => {
    const known = new Set(keys);
    expect(Object.keys(table).filter((key) => !known.has(key))).toEqual([]);
  });

  it.skipIf(!ENGLISH_READY).each(tables)(
    "%s 每个键都有英文",
    (_name, table, keys) => {
      expect(keys.filter((key) => !Object.hasOwn(table, key))).toEqual([]);
    },
  );

  it("能查出占位符不一致、混进汉字与空译文", () => {
    expect(
      entryProblems({
        "第 {n} 章": "Chapter {m}",
        "共 {n} 项": ["One item", "{n} 项"],
        "<1>确认</1>": "Confirm",
        保存: "",
      }),
    ).toEqual([
      "第 {n} 章 → 少了 {n}",
      "第 {n} 章 → 多了 {m}",
      "共 {n} 项 → 英文里有汉字",
      "<1>确认</1> → 少了 </1> <1>",
      "保存 → 英文是空的",
    ]);
  });
});
