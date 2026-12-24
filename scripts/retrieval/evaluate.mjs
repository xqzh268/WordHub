// 评测主体：建好语料项目，用录制的查询词跑产品里的正式工具与候选方案，统计指标。
// 正式工具由调用方传入（脚本用构建产物，单测用源码），改了检索实现，数字会跟着变。
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { indexOr, passages } from "./candidates.mjs";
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
  const documents = { novel: [], thesis: [] };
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
    const event = store.appendEvent({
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
    documents[projectId]?.push({
      id: event.id,
      file: payload.relativePath,
      where: payload.relativePath ?? `第 ${event.seq} 条`,
      text: payload.text,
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

  const folder = project("novel");
  chapterRevisions.forEach((revisions, index) => {
    for (const text of revisions)
      append("novel", "novel-s1", "revision.committed", {
        relativePath: chapterFile(index + 1),
        text,
      });
  });
  talk("novel", SESSIONS.history);
  project("thesis", "academic");
  talk("thesis", SESSIONS.thesis);
  project("decoy");
  for (const text of DECOY)
    append("decoy", "decoy-s1", "revision.committed", {
      relativePath: "chapters/第一章.md",
      text,
    });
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
  const db = new DatabaseSync(path.join(root, "store", "wordhub.sqlite"), {
    readOnly: true,
  });
  const referencePassages = passages(
    referenceBooks.flatMap((book) =>
      book.body.split(/\n{2,}(?=第.章|[一二三四]、)/u).map((text, index) => ({
        id: `${book.title}-${index}`,
        where: `《${book.title}》${text.split("\n")[0]}`,
        text,
      })),
    ),
  );
  const novelPassages = passages(documents.novel);
  const thesisPassages = passages(documents.thesis);
  const novelIndex = indexOr(db, "novel");
  const thesisIndex = indexOr(db, "thesis");
  const history = toolOf("novel", "history.search");
  return {
    retrievers: {
      现状: {
        chapter: history,
        history,
        thesis: toolOf("thesis", "history.search"),
        reference: toolOf("novel", "reference.search"),
      },
      // 参考库没有全文索引，两个候选都按段落检索。
      "沿用索引＋排序摘录": {
        chapter: novelIndex,
        history: novelIndex,
        thesis: thesisIndex,
        reference: referencePassages,
      },
      按段落检索: {
        chapter: novelPassages,
        history: novelPassages,
        thesis: thesisPassages,
        reference: referencePassages,
      },
    },
    close: () => {
      db.close();
      store.close();
    },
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

/** 返回 { [方案]: { rows, total, bySource, byKind, leaks, ms } }。 */
export async function evaluate(deps) {
  const queries = loadQueries();
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "wordhub-retrieval-"));
  const { retrievers, close } = await buildProjects(deps, root);
  try {
    const report = {};
    for (const [name, search] of Object.entries(retrievers)) {
      const rows = [];
      let elapsed = 0;
      let calls = 0;
      for (const question of QUESTIONS) {
        const run = search[question.source];
        const outputs = [];
        for (const query of queries[question.id].calls) {
          const started = performance.now();
          // 工具报错与没有结果一样，模型拿不到答案。
          outputs.push(
            await Promise.resolve()
              .then(() => run(query))
              .catch((error) => `错误：${error.message}`),
          );
          elapsed += performance.now() - started;
          calls += 1;
        }
        const empty = outputs.every(
          (text) => !text || text === "[]" || text.startsWith("错误："),
        );
        const has = (text) =>
          Boolean(question.answer) && text.includes(question.answer);
        rows.push({
          id: question.id,
          source: question.source,
          kind: question.kind,
          usable: outputs.some((text) => has(text.slice(0, USABLE_CHARS))),
          found: outputs.some(has),
          empty,
          chars: outputs.reduce((sum, text) => sum + text.length, 0),
          leaked: outputs.some((text) =>
            DECOY.some((line) => text.includes(line)),
          ),
        });
      }
      report[name] = {
        rows,
        total: summarize(rows),
        bySource: Object.fromEntries(
          Object.keys(SOURCES).map((source) => [
            source,
            summarize(rows.filter((row) => row.source === source)),
          ]),
        ),
        byKind: Object.fromEntries(
          ["word", "para"].map((kind) => [
            kind,
            summarize(rows.filter((row) => row.kind === kind)),
          ]),
        ),
        leaks: rows.filter((row) => row.leaked).length,
        ms: elapsed / calls,
      };
    }
    return report;
  } finally {
    close();
    await fs.promises
      .rm(root, { recursive: true, force: true })
      .catch(() => {});
  }
}

/** 写进仓库的基线：只留与机器无关的数字，每题记录是否可用命中。 */
export const toBaseline = (report) =>
  Object.fromEntries(
    Object.entries(report).map(([name, { rows, total, bySource, leaks }]) => [
      name,
      {
        total,
        bySource,
        leaks,
        usable: rows.filter((row) => row.usable).map((row) => row.id),
      },
    ]),
  );
