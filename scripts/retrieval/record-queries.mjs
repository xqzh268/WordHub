// 录制查询词：把作者的问题和正式的工具说明交给测试模型，记下它实际发出的查询。
// 用法：node scripts/retrieval/record-queries.mjs。问法与工具说明都没变的直接沿用。
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { createBuiltinTools } from "../../packages/runtime/dist/tools/builtin.js";
import { requireTestChannel } from "../lib/test-channel.mjs";
import { QUESTIONS } from "./dataset.mjs";
import { ask, inBatches } from "./model.mjs";

const channel = requireTestChannel("检索查询词录制");
const file = path.join(import.meta.dirname, "queries.json");
const old = fs.existsSync(file)
  ? JSON.parse(fs.readFileSync(file, "utf8"))
  : { queries: {} };
const builtin = createBuiltinTools({
  referenceList: true,
  referenceSearch: true,
  referenceRead: true,
});
const toolFor = (source) => {
  const name = source === "reference" ? "reference.search" : "history.search";
  const tool = builtin.find((item) => item.name === name);
  return {
    name: name.replace(".", "_"),
    description: tool.description,
    input_schema: tool.parameters,
  };
};
/** 说明与参数的摘要；变了就要重录，因为模型会按说明决定怎么写查询词。 */
const digest = (source) =>
  createHash("sha256")
    .update(JSON.stringify(toolFor(source)))
    .digest("hex")
    .slice(0, 12);
const tools = { history: digest("history"), reference: digest("reference") };
const keyOf = (source) => (source === "reference" ? "reference" : "history");
const ROLE = {
  chapter:
    "你是小说项目《夜雨质库》的编辑。已写各章的正文都能用 history_search 查到。",
  history:
    "你是小说项目《夜雨质库》的编辑。项目里以往的对话都能用 history_search 查到。",
  thesis:
    "你是硕士论文《图书馆座位预约系统的设计与实现》的写作助手。项目里以往的对话都能用 history_search 查到。",
  reference:
    "你是小说项目《夜雨质库》的编辑。参考库里有《雪夜渡》与《长安坊市小考》，能用 reference_search 查到。",
};

/** 先收下仍然有效的旧记录，中途停下也不会丢。 */
const queries = Object.fromEntries(
  QUESTIONS.flatMap(({ id, ask: question, source }) => {
    const key = keyOf(source);
    return old.queries[id]?.ask === question && old.tools?.[key] === tools[key]
      ? [[id, old.queries[id]]]
      : [];
  }),
);
const save = () =>
  fs.writeFileSync(
    file,
    `${JSON.stringify(
      {
        model: channel.model,
        tools,
        queries: Object.fromEntries(
          QUESTIONS.flatMap(({ id }) =>
            queries[id] ? [[id, queries[id]]] : [],
          ),
        ),
      },
      null,
      2,
    )}\n`,
  );
await inBatches(QUESTIONS, 1, async ({ id, ask: question, source }) => {
  if (queries[id]) return;
  const { tools: requested } = await ask({
    system: `${ROLE[source]}回答作者的问题前必须先用工具查找，不要凭印象回答。`,
    prompt: question,
    tools: [toolFor(source)],
  });
  const calls = requested.map((tool) => tool.input.query).filter(Boolean);
  if (!calls.length) throw new Error(`${id} 没有发出查询`);
  // 模型可能同时发出几个查询，都保留；评测按次序合并结果。
  queries[id] = { ask: question, calls };
  save();
});
save();
console.log(`已录制 ${Object.keys(queries).length} 题`);
