// 把 spec 与 corpus 组装成评测数据：语料条目、带标注的问题，以及标注核对。
import fs from "node:fs";
import path from "node:path";
import { LONG_SESSION } from "../fixtures/long-session.mjs";
import { ABSENT, CHAPTERS, REFERENCES, TALKS, THESIS_TALKS } from "./spec.mjs";

export const corpus = JSON.parse(
  fs.readFileSync(path.join(import.meta.dirname, "corpus.json"), "utf8"),
);
const text = (id) => corpus.texts[id];

/** 小说项目的两个会话与学术项目的一个会话，均为 [作者, 助手]。 */
export const SESSIONS = {
  history: {
    写作约定: LONG_SESSION,
    情节讨论: TALKS.map(([user], index) => [user, text(`talk-${index + 1}`)]),
  },
  thesis: {
    论文讨论: THESIS_TALKS.map(([user], index) => [
      user,
      text(`thesis-${index + 1}`),
    ]),
  },
};
export const chapterFile = (number) =>
  `chapters/第${"一二三四五六七八九十"[number - 1] ?? ["十一", "十二"][number - 11]}章.md`;
/** 每章的全部修订，最后一个是现行版本。 */
export const chapterRevisions = CHAPTERS.map((item, index) =>
  [...(corpus.revisions[index + 1] ?? []), text(`chapter-${index + 1}`)].map(
    (body) => `# ${item.title}\n\n${body}\n`,
  ),
);
export const referenceBooks = REFERENCES.map((book, bookIndex) => ({
  ...book,
  body: book.chapters
    .map(
      (item, index) =>
        `${item.title}\n\n${text(`reference-${bookIndex + 1}-${index + 1}`)}`,
    )
    .join("\n\n"),
}));

/** long-session 里只在助手或作者的一次发言中出现的内容。 */
const LONG_QUESTIONS = [
  [
    "凶手是账房先生老秦，动机是替女儿还债",
    "凶手的三个备选方案分别是什么？",
    "para",
  ],
  [
    "可以叫“沉沙”，取井底沉物与旧案翻出之意",
    "第二卷的卷名有过哪些备选，寓意是什么？",
    "word",
  ],
  [
    "前半章稍慢，查账的部分占了一半篇幅",
    "第四章的节奏当时评价怎么样？",
    "word",
  ],
  [
    "前文可以多写几处他对老秦的同情作铺垫",
    "为主角对凶手的态度，建议过哪些铺垫？",
    "para",
  ],
  [
    "建议在第二章先写到他常去城南送钱",
    "凶手的伏笔建议埋在哪一章，怎么埋？",
    "para",
  ],
  ["目前约一百八十字，不算长", "第一章开头的雨景有多长？", "word"],
];

/** { id, source: history|chapter|thesis|reference, ask, answer, kind }；没有答案的 kind 为 none。 */
export const QUESTIONS = [
  ...CHAPTERS.flatMap((item) =>
    item.keys.map(([answer, ask, kind]) => ({
      source: "chapter",
      ask,
      answer,
      kind,
    })),
  ),
  ...TALKS.map(([, answer, ask, kind]) => ({
    source: "history",
    ask,
    answer,
    kind,
  })),
  ...LONG_QUESTIONS.map(([answer, ask, kind]) => ({
    source: "history",
    ask,
    answer,
    kind,
  })),
  ...THESIS_TALKS.map(([, answer, ask, kind]) => ({
    source: "thesis",
    ask,
    answer,
    kind,
  })),
  ...REFERENCES.flatMap((book) =>
    book.chapters.flatMap((item) =>
      item.keys.map(([answer, ask, kind]) => ({
        source: "reference",
        ask,
        answer,
        kind,
      })),
    ),
  ),
  ...ABSENT.map(([source, ask]) => ({ source, ask, kind: "none" })),
].map((question, index) => ({ id: `Q${index + 1}`, ...question }));

/** 每个答案原句只能出现在一个条目里（同一章的不同修订算一个）；返回发现的问题。 */
export function verifyLabels() {
  const documents = [
    ...Object.entries(SESSIONS).flatMap(([project, sessions]) =>
      Object.entries(sessions).flatMap(([name, turns]) =>
        turns.flatMap(([user, reply], index) => [
          { id: `${project}/${name}/${index + 1}/作者`, body: user },
          { id: `${project}/${name}/${index + 1}/答复`, body: reply },
        ]),
      ),
    ),
    ...CHAPTERS.map((item, index) => ({
      id: item.title,
      body: chapterRevisions[index].at(-1),
    })),
    ...Object.entries(corpus.texts)
      .filter(([id]) => id.startsWith("reference-"))
      .map(([id, body]) => ({ id, body })),
  ];
  return QUESTIONS.flatMap(({ id, answer, ask }) => {
    if (!answer) return [];
    const found = documents.filter((item) => item.body?.includes(answer));
    return found.length === 1
      ? []
      : [
          `${id}「${ask}」的答案出现在 ${found.length} 处：${found.map((item) => item.id).join("、")}`,
        ];
  });
}
