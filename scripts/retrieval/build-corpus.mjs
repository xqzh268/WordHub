// 生成检索评测的语料：请测试模型围绕 spec.mjs 里的关键句扩写，核对逐字出现后写入 corpus.json。
// 只在改动 spec 后运行：node scripts/retrieval/build-corpus.mjs。已有且仍合格的条目直接沿用。
import fs from "node:fs";
import path from "node:path";
import { requireTestChannel } from "../lib/test-channel.mjs";
import { ask, inBatches } from "./model.mjs";
import { CHAPTERS, REFERENCES, REVISED, TALKS, THESIS_TALKS } from "./spec.mjs";

requireTestChannel("检索评测语料");
const file = path.join(import.meta.dirname, "corpus.json");
const old = fs.existsSync(file)
  ? JSON.parse(fs.readFileSync(file, "utf8"))
  : {};
const rest =
  "不要写标题，不要解释，只输出正文。必须原样包含下面每一句，一个字也不能改，分散放在合适的位置，前后自然衔接：\n";
const quoted = (keys) => keys.map((key) => `- ${key}`).join("\n");

/** @type {{ id: string, keys: string[], min: number, prompt: string }[]} */
const jobs = [
  ...CHAPTERS.map((item, index) => ({
    id: `chapter-${index + 1}`,
    keys: item.keys.map(([key]) => key),
    min: 600,
    prompt: `写一段唐代背景的探案小说正文，约 900 字。第三人称，冷峻克制，不用感叹号。\n本章：${item.title}。内容：${item.goal}。\n主要人物：裴照（不良人）、沈青萝、周怀仁（裴照上司）、老秦（质库账房）。只写本章内容，不要预告后文，不要提前揭示凶手。\n${rest}${quoted(item.keys.map(([key]) => key))}`,
  })),
  ...REFERENCES.flatMap((book, bookIndex) =>
    book.chapters.map((item, index) => ({
      id: `reference-${bookIndex + 1}-${index + 1}`,
      keys: item.keys.map(([key]) => key),
      min: 500,
      prompt: `写一段约 700 字的文字，出自《${book.title}》，${book.about}。\n本节：${item.title}。\n${rest}${quoted(item.keys.map(([key]) => key))}`,
    })),
  ),
  ...[
    ["talk", TALKS, "作者正在写唐代探案小说《夜雨质库》，你是写作助手"],
    [
      "thesis",
      THESIS_TALKS,
      "作者正在写硕士论文《图书馆座位预约系统的设计与实现》，你是写作助手",
    ],
  ].flatMap(([kind, talks, role]) =>
    talks.map(([user, key], index) => ({
      id: `${kind}-${index + 1}`,
      keys: [key],
      min: 150,
      prompt: `${role}。请回答作者的问题，约 250 字，给出具体建议与理由。\n作者的问题：${user}\n${rest}${quoted([key])}`,
    })),
  ),
];

const texts = {};
/** 旧修订：从末尾删去若干段，模拟逐次扩写。 */
function revisionsOf(chapter, count) {
  const paragraphs = texts[`chapter-${chapter}`]?.split(/\n+/u) ?? [];
  return Array.from({ length: count - 1 }, (_, index) =>
    paragraphs
      .slice(0, Math.max(1, paragraphs.length - (count - 1 - index)))
      .join("\n\n"),
  );
}
/** 每生成一段就保存，中断后重跑只补缺的。 */
function save() {
  const ordered = Object.fromEntries(
    jobs.flatMap(({ id }) => (texts[id] ? [[id, texts[id]]] : [])),
  );
  const revisions = Object.fromEntries(
    Object.entries(REVISED).map(([chapter, count]) => [
      chapter,
      revisionsOf(chapter, count),
    ]),
  );
  fs.writeFileSync(
    file,
    `${JSON.stringify({ texts: ordered, revisions }, null, 2)}\n`,
  );
}

await inBatches(jobs, 1, async (job) => {
  const valid = (text) =>
    typeof text === "string" &&
    text.length >= job.min &&
    job.keys.every((key) => text.split(key).length === 2);
  let text = old.texts?.[job.id];
  for (let attempt = 0; attempt < 5 && !valid(text); attempt += 1)
    text = (await ask({ prompt: job.prompt })).text.trim();
  if (!valid(text)) throw new Error(`${job.id} 多次生成都没有逐字包含关键句`);
  texts[job.id] = text;
  save();
});
console.log(
  `已写入 ${jobs.length} 段，共 ${Object.values(texts).join("").length} 字`,
);
