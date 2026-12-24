// 候选检索方案，只用于评测对照，不进产品。都不需要语义模型，也不改变事件日志。
//   index-or：沿用现有的逐字全文索引，把整句匹配改成“任一双字词命中，按相关度排序”，只摘录命中处附近。
//   passages：按约 300 字切段后再排序，段落短，相关度更准；代价是要新建索引。

/** 返回内容的字符上限与每条摘录的长度。 */
const RESULT_CHARS = 4000;
const EXCERPT_CHARS = 400;
const PASSAGE_CHARS = 300;
const CJK = /[\u3400-\u4dbf\u4e00-\u9fff]/u;

/** 中文取相邻双字，英文与数字取整词；单个汉字的查询保留单字。 */
export function terms(text) {
  return [
    ...text
      .toLowerCase()
      .matchAll(/[\u3400-\u4dbf\u4e00-\u9fff]+|[a-z0-9_]+/gu),
  ].flatMap(([run]) =>
    CJK.test(run) && run.length > 1
      ? Array.from({ length: run.length - 1 }, (_, index) =>
          run.slice(index, index + 2),
        )
      : [run],
  );
}

/** 命中的不同词最多的一段，长度不超过 size。 */
export function bestWindow(text, words, size) {
  if (text.length <= size) return text;
  const lower = text.toLowerCase();
  let best = { score: -1, start: 0 };
  for (let start = 0; start < text.length; start += Math.floor(size / 4)) {
    const window = lower.slice(start, start + size);
    const score = words.filter((word) => window.includes(word)).length;
    if (score > best.score) best = { score, start };
  }
  return text.slice(best.start, best.start + size);
}

/** 依次放入摘录，总长不超过上限。 */
function render(items) {
  const lines = [];
  let used = 0;
  for (const { where, text } of items) {
    const line = `【${where}】${text.replace(/\s+/gu, " ")}`;
    if (used + line.length > RESULT_CHARS) break;
    lines.push(line);
    used += line.length + 1;
  }
  return lines.join("\n");
}

/** 同一文件的多次修订只留最新一次。documents 按时间先后排列。 */
export function latestOnly(documents) {
  const latest = new Map();
  for (const item of documents) latest.set(item.file ?? item.id, item);
  return documents.filter((item) => latest.get(item.file ?? item.id) === item);
}

/** 沿用现有索引：db 是事件库的只读连接。 */
export function indexOr(db, projectId) {
  return (query) => {
    const words = [...new Set(terms(query))];
    if (!words.length) return "";
    const match = words
      .map((word) => `"${CJK.test(word) ? [...word].join(" ") : word}"`)
      .join(" OR ");
    const rows = db
      .prepare(
        "SELECT e.id, e.seq, e.payload_json FROM events e JOIN event_fts f ON f.event_id=e.id WHERE f.project_id=? AND f.body MATCH ? ORDER BY bm25(event_fts), e.seq DESC LIMIT 60",
      )
      .all(projectId, match);
    const seen = new Set();
    const items = [];
    for (const row of rows) {
      const payload = JSON.parse(row.payload_json);
      const key = payload.relativePath ?? row.id;
      if (seen.has(key)) continue;
      seen.add(key);
      // 命中的可能是旧修订，换成同一文件的现行内容再摘录。
      const current = payload.relativePath
        ? (JSON.parse(
            db
              .prepare(
                "SELECT payload_json FROM events WHERE project_id=? AND type='revision.committed' AND json_extract(payload_json,'$.relativePath')=? ORDER BY seq DESC LIMIT 1",
              )
              .get(projectId, payload.relativePath)?.payload_json ??
              row.payload_json,
          ).text ?? "")
        : payload.text;
      items.push({
        where: payload.relativePath ?? `第 ${row.seq} 条`,
        text: bestWindow(current, words, EXCERPT_CHARS),
      });
    }
    return render(items);
  };
}

/** 按句界切成约 300 字的段。 */
function split(text) {
  const parts = [];
  let current = "";
  for (const sentence of text.split(/(?<=[。？！；\n])/u)) {
    if (current && current.length + sentence.length > PASSAGE_CHARS) {
      parts.push(current);
      current = "";
    }
    current += sentence;
  }
  if (current.trim()) parts.push(current);
  return parts;
}

/** 段落级 BM25。documents：{ id, where, text, file? }。 */
export function passages(documents) {
  const list = latestOnly(documents).flatMap(({ where, text }) =>
    split(text).map((part) => {
      const counts = new Map();
      const words = terms(part);
      for (const word of words) counts.set(word, (counts.get(word) ?? 0) + 1);
      return { where, text: part, counts, length: words.length };
    }),
  );
  const average =
    list.reduce((sum, item) => sum + item.length, 0) / (list.length || 1);
  const containing = new Map();
  for (const { counts } of list)
    for (const word of counts.keys())
      containing.set(word, (containing.get(word) ?? 0) + 1);
  // 段落按双字建索引，模型却常用“篙”“井”这样的单字查询，单字直接在原文里数。
  const isSingle = (word) => word.length === 1 && CJK.test(word);
  const countOf = (item, word) =>
    isSingle(word)
      ? item.text.split(word).length - 1
      : (item.counts.get(word) ?? 0);
  const idf = (word) => {
    const count = isSingle(word)
      ? list.filter((item) => item.text.includes(word)).length
      : (containing.get(word) ?? 0);
    return Math.log(1 + (list.length - count + 0.5) / (count + 0.5));
  };
  return (query) => {
    const words = [...new Set(terms(query))];
    const ranked = list
      .map((item, index) => {
        let score = 0;
        for (const word of words) {
          const count = countOf(item, word);
          if (count)
            score +=
              (idf(word) * count * 2.2) /
              (count + 1.2 * (0.25 + (0.75 * item.length) / average));
        }
        return { item, index, score };
      })
      .filter(({ score }) => score > 0)
      .sort((a, b) => b.score - a.score || b.index - a.index);
    return render(ranked.map(({ item }) => item));
  };
}
