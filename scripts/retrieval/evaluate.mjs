// 评测主体：建好语料项目，用录制的查询词跑产品里的正式工具，统计指标。
// 正式工具由调用方传入（脚本用构建产物，单测用源码），改了检索实现，数字会跟着变。
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  chapterFile,
  chapterRevisions,
  QUESTIONS,
  referenceBooks,
  SESSIONS,
} from "./dataset.mjs";
import { DECOY } from "./spec.mjs";

/** 主指标的篇幅：答案要出现在返回结果的前这么多字符里。 */
export const USABLE_CHARS = 4000;
export const SOURCES = {
  chapter: "已写章节",
  history: "以往对话",
  thesis: "论文对话",
  reference: "参考库",
};

const loadQueries = () =>
  JSON.parse(
    fs.readFileSync(path.join(import.meta.dirname, "queries.json"), "utf8"),
  ).queries;

const AGENT = { name: "editor", tools: ["history.search", "reference.search"] };

async function buildProjects(
  { WordHubStore, projectTools, importReference },
  root,
) {
  const store = new WordHubStore(path.join(root, "store"));
  const project = (id, kind = "novel") => {
    const folder = path.join(root, id);
    fs.mkdirSync(folder, { recursive: true });
    store.createProject({ id, name: id, folderPath: folder, kind });
    store.createSession({ id: `${id}-s1`, projectId: id, title: "评测" });
    return folder;
  };
  let clock = Date.UTC(2026, 0, 1);
  const append = (projectId, sessionId, type, payload) => {
    clock += 1000;
    store.appendEvent({
      schemaVersion: 1,
      projectId,
      sessionId,
      runId: `run-${clock}`,
      type,
      actor: { type: type === "chat.user_message" ? "user" : "agent", id: "x" },
      occurredAt: new Date(clock).toISOString(),
      visibility: "room",
      payload,
    });
  };
  const talk = (projectId, sessions) => {
    for (const [title, turns] of Object.entries(sessions)) {
      const id = `${projectId}-${title}`;
      store.createSession({ id, projectId, title });
      for (const [user, reply] of turns) {
        append(projectId, id, "chat.user_message", { text: user });
        append(projectId, id, "run.finished", { text: reply, ok: true });
      }
    }
  };

  const write = (base, name, text) => {
    const target = path.join(base, name);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, text);
  };

  const folder = project("novel");
  chapterRevisions.forEach((revisions, index) => {
    for (const text of revisions)
      append("novel", "novel-s1", "revision.committed", {
        relativePath: chapterFile(index + 1),
        text,
      });
    write(folder, chapterFile(index + 1), revisions.at(-1));
  });
  talk("novel", SESSIONS.history);
  project("thesis", "academic");
  talk("thesis", SESSIONS.thesis);
  write(project("decoy"), chapterFile(1), DECOY.join("\n"));
  talk("decoy", { 干扰: DECOY.map((text) => [text, text]) });
  for (const book of referenceBooks) {
    const file = path.join(root, `${book.title}.txt`);
    fs.writeFileSync(file, book.body);
    await importReference(folder, file);
  }

  const toolOf = (projectId, name) => {
    const tool = projectTools({
      store,
      projectId,
      sessionId: `${projectId}-s1`,
      runId: "run-eval",
      projectPath: path.join(root, projectId),
      agent: AGENT,
      event: () => "",
      approved: new Map(),
    }).tools.find((item) => item.name === name);
    if (!tool) throw new Error(`没有工具 ${name}`);
    return async (query) => {
      const { content } = await tool.execute("eval", { query });
      return content.map((block) => block.text ?? "").join("");
    };
  };
  const history = toolOf("novel", "history.search");
  return {
    search: {
      chapter: history,
      history,
      thesis: toolOf("thesis", "history.search"),
      reference: toolOf("novel", "reference.search"),
    },
    close: () => store.close(),
  };
}

const median = (values) =>
  [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)] ?? 0;
const rate = (list, test) =>
  list.length ? list.filter(test).length / list.length : 0;

function summarize(rows) {
  const answered = rows.filter((row) => row.kind !== "none");
  return {
    题数: answered.length,
    可用命中: rate(answered, (row) => row.usable),
    命中: rate(answered, (row) => row.found),
    空结果: rate(answered, (row) => row.empty),
    字符中位数: median(rows.map((row) => row.chars)),
    字符最大值: Math.max(...rows.map((row) => row.chars)),
  };
}

const isEmpty = (text) =>
  !text || text === "[]" || /^(错误：|没有找到)/u.test(text);

/** 返回 { rows, total, bySource, byKind, leaks, longest, ms }；longest 是单次返回的最大字符数。 */
export async function evaluate(deps) {
  const queries = loadQueries();
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "wordhub-retrieval-"));
  const { search, close } = await buildProjects(deps, root);
  try {
    const rows = [];
    let elapsed = 0;
    let calls = 0;
    let longest = 0;
    for (const question of QUESTIONS) {
      const outputs = [];
      for (const query of queries[question.id].calls) {
        const started = performance.now();
        // 工具报错与没有结果一样，模型拿不到答案。
        const text = await search[question.source](query).catch(
          (error) => `错误：${error.message}`,
        );
        elapsed += performance.now() - started;
        calls += 1;
        if (question.source !== "reference")
          longest = Math.max(longest, text.length);
        outputs.push(text);
      }
      const has = (text) =>
        Boolean(question.answer) && text.includes(question.answer);
      rows.push({
        id: question.id,
        source: question.source,
        kind: question.kind,
        usable: outputs.some((text) => has(text.slice(0, USABLE_CHARS))),
        found: outputs.some(has),
        empty: outputs.every(isEmpty),
        chars: outputs.reduce((sum, text) => sum + text.length, 0),
        leaked: outputs.some((text) =>
          DECOY.some((line) => text.includes(line)),
        ),
      });
    }
    const group = (key, values) =>
      Object.fromEntries(
        values.map((value) => [
          value,
          summarize(rows.filter((row) => row[key] === value)),
        ]),
      );
    return {
      rows,
      total: summarize(rows),
      bySource: group("source", Object.keys(SOURCES)),
      byKind: group("kind", ["word", "para"]),
      leaks: rows.filter((row) => row.leaked).length,
      longest,
      ms: elapsed / calls,
    };
  } finally {
    close();
    await fs.promises
      .rm(root, { recursive: true, force: true })
      .catch(() => {});
  }
}

/** 写进仓库的基线：只留与机器无关的数字，每题记录是否可用命中。 */
export const toBaseline = ({ rows, total, bySource, leaks, longest }) => ({
  total,
  bySource,
  leaks,
  longest,
  usable: rows.filter((row) => row.usable).map((row) => row.id),
});
