import type { NovelFact, ProjectKind } from "@wordhub/contracts";
import { normalizeChapterPath } from "@wordhub/novel";
import { verifyCitations } from "./citations.js";

export type FactProposal = Pick<
  NovelFact,
  | "kind"
  | "subject"
  | "object"
  | "relation"
  | "statement"
  | "chapter"
  | "quote"
  | "note"
>;

/** 核对并记下一条待确认事实；不合格时抛出原因，与已有的未驳回事实相同时不再写入。 */
export async function proposeFact(
  target: {
    projectPath: string;
    projectKind: ProjectKind;
    documentDir: string;
    runId: string;
    existing: () => readonly NovelFact[];
    emit: (payload: FactProposal & { factId: string }) => void;
  },
  value: FactProposal,
): Promise<{ factId: string; duplicate?: boolean }> {
  const { projectKind, documentDir } = target;
  const academic = projectKind === "academic";
  const chapter = normalizeChapterPath(value.chapter);
  const latexChapter = academic && /^chapters\/.+\.tex$/iu.test(chapter);
  if (!chapter.startsWith(`${documentDir}/`) && !latexChapter)
    throw new Error(`事实的出处必须是 ${documentDir}/ 下的文稿文件。`);
  const isRelation = value.kind === "relation";
  const object = value.object?.trim();
  const relation = value.relation?.trim();
  if (isRelation && (!object || !relation))
    throw new Error(
      academic
        ? "概念关系必须同时给出 object（另一端概念）和 relation（关系名）。"
        : "人物关系必须同时给出 object（另一端人物）和 relation（关系名）。",
    );
  if (isRelation && object === value.subject.trim())
    throw new Error(
      academic
        ? "概念关系的两端不能是同一个概念。"
        : "人物关系的两端不能是同一个人。",
    );
  await verifyCitations(
    target.projectPath,
    academic ? "format" : "style",
    [{ source: chapter, quote: value.quote }],
    { kind: projectKind, documentDir },
  );
  const existing = target.existing();
  const same = existing.find(
    (fact) =>
      fact.status !== "rejected" &&
      fact.chapter === chapter &&
      fact.subject === value.subject &&
      fact.statement === value.statement &&
      (fact.object ?? "") === (isRelation ? object : "") &&
      (fact.relation ?? "") === (isRelation ? relation : ""),
  );
  if (same) return { factId: same.id, duplicate: true };
  const factId = `fact_${target.runId}_${Date.now().toString(36)}_${existing.length}`;
  // 只有关系事实才带 object / relation，别的类别里多给的字段不入库
  const { object: _o, relation: _r, ...rest } = value;
  target.emit({
    factId,
    ...rest,
    ...(isRelation ? { object, relation } : {}),
    chapter,
  });
  return { factId };
}
