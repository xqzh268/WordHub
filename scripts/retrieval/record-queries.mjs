// 录制查询词：把作者的问题和正式的工具说明交给测试模型，记下它实际发出的查询。
// 用法：node scripts/retrieval/record-queries.mjs。已录过且问法未变的直接沿用。
import fs from "node:fs";
import path from "node:path";
import { createBuiltinTools } from "../../packages/runtime/dist/tools/builtin.js";
import { requireTestChannel } from "../lib/test-channel.mjs";
import { QUESTIONS } from "./dataset.mjs";
import { ask, inBatches } from "./model.mjs";

const channel = requireTestChannel("检索查询词录制");
const file = path.join(import.meta.dirname, "queries.json");
const old = fs.existsSync(file)
  ? JSON.parse(fs.readFileSync(file, "utf8")).queries
  : {};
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

const queries = {};
const save = () =>
  fs.writeFileSync(
    file,
    `${JSON.stringify(
      {
        model: channel.model,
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
  if (old[id]?.ask === question) {
    queries[id] = old[id];
    return;
  }
  const { tools } = await ask({
    system: `${ROLE[source]}回答作者的问题前必须先用工具查找，不要凭印象回答。`,
    prompt: question,
    tools: [toolFor(source)],
  });
  const calls = tools.map((tool) => tool.input.query).filter(Boolean);
  if (!calls.length) throw new Error(`${id} 没有发出查询`);
  // 模型可能同时发出几个查询，都保留；评测按次序合并结果。
  queries[id] = { ask: question, calls };
  save();
});
save();
console.log(`已录制 ${Object.keys(queries).length} 题`);
