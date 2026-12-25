// 导出需要翻译的中文：node scripts/i18n-keys.mjs [输出文件]，不写文件名就打印。
// 一词两义的键带说明（“目录‹章节›”），说明只给译者看，中文界面不显示。
// ui 是界面与主进程的键；messages 是后台会显示给作者的文字，变量按出现顺序写成 {0}{1}…。
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import ts from "typescript";
import YAML from "yaml";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const DESKTOP = "apps/desktop/src";
const HAN = /\p{Script=Han}/u;
/** 只有标点的拼接（如 `${a}：${b}`）同样要按语言换。 */
const CHINESE = /[\p{Script=Han}，。：；！？、《》「」【】（）]/u;
const TRANSLATORS = new Set(["t", "m", "tm", "rich"]);
/** 角色名的英文在 i18n/roles.ts，不算待译的键。 */
const ROLE = "role";
const CONTEXT_CHARS = 160;

function sourceFiles(dir) {
  return fs
    .readdirSync(path.join(ROOT, dir), { withFileTypes: true })
    .flatMap((entry) => {
      const file = `${dir}/${entry.name}`;
      if (entry.isDirectory()) return sourceFiles(file);
      return /\.tsx?$/u.test(entry.name) &&
        !/\.test\.ts$|\.d\.ts$|^test-/u.test(entry.name)
        ? [file]
        : [];
    });
}

function parse(file) {
  const text = fs.readFileSync(path.join(ROOT, file), "utf8");
  return ts.createSourceFile(
    file,
    text,
    ts.ScriptTarget.Latest,
    true,
    file.endsWith("x") ? ts.ScriptKind.TSX : ts.ScriptKind.TS,
  );
}

const at = (source, node) =>
  `${source.fileName}:${source.getLineAndCharacterOfPosition(node.getStart()).line + 1}`;

/** 从节点往外的各层：函数、变量、属性、调用的名字。 */
function* enclosing(node) {
  for (let child = node, parent = node.parent; parent; ) {
    if (ts.isThrowStatement(parent)) yield "throw";
    else if (ts.isNewExpression(parent)) yield parent.expression.getText();
    else if (ts.isCallExpression(parent) && parent.expression !== child)
      yield `${parent.expression.getText().split(".").at(-1)}()`;
    else if (
      (ts.isPropertyAssignment(parent) ||
        ts.isVariableDeclaration(parent) ||
        ts.isJsxAttribute(parent) ||
        ts.isFunctionLike(parent)) &&
      parent.name
    )
      yield parent.name.getText();
    else if (ts.isJsxElement(parent))
      yield `<${parent.openingElement.tagName.getText()}>`;
    child = parent;
    parent = parent.parent;
  }
}

/** t(条件 ? "甲" : "乙") 这样的第一个参数里有几个键就取几个。 */
function literals(node) {
  if (ts.isStringLiteralLike(node)) return [node];
  if (ts.isParenthesizedExpression(node)) return literals(node.expression);
  if (ts.isConditionalExpression(node))
    return [...literals(node.whenTrue), ...literals(node.whenFalse)];
  return [];
}

/** 界面与主进程：全部的键，以及没有经过 t / m / tm / rich 的中文。 */
export function scanDesktop() {
  const keys = new Map();
  const roles = new Set();
  const loose = [];
  const mismatched = [];
  const files = sourceFiles(DESKTOP).filter(
    (file) => !/\/i18n\/(?:en-[a-z]+|untranslated|roles)\.ts$/u.test(file),
  );
  for (const file of files) {
    const source = parse(file);
    const taken = new Set();
    const visit = (node) => {
      if (ts.isImportDeclaration(node)) return;
      const name = ts.isCallExpression(node) && node.expression.getText();
      if (name === ROLE)
        for (const literal of literals(node.arguments[0])) {
          taken.add(literal);
          roles.add(literal.text);
        }
      if (name && TRANSLATORS.has(name) && node.arguments[0]) {
        mismatched.push(...parameterProblems(source, node, name));
        for (const literal of literals(node.arguments[0])) {
          taken.add(literal);
          const known = keys.get(literal.text) ?? { where: [], context: "" };
          known.where.push(at(source, literal));
          known.context ||= describe(node);
          keys.set(literal.text, known);
        }
      }
      const text = ts.isTemplateExpression(node)
        ? [node.head, ...node.templateSpans.map((span) => span.literal)]
            .map((part) => part.text)
            .join("{}")
        : ts.isStringLiteralLike(node) ||
            ts.isJsxText(node) ||
            node.kind === ts.SyntaxKind.RegularExpressionLiteral
          ? node.text
          : "";
      if (CHINESE.test(text) && !taken.has(node))
        loose.push({
          file: file.slice(DESKTOP.length + 1),
          at: at(source, node),
          text,
        });
      ts.forEachChild(node, visit);
    };
    visit(source);
  }
  return {
    keys: [...keys].map(([key, value]) => ({ key, ...value })),
    roles: [...roles],
    loose,
    mismatched,
  };
}

/** 句式里的占位符要与传入的参数名一一对应，写错了界面上会露出 {n}。 */
function parameterProblems(source, call, name) {
  const holes = literals(call.arguments[0]).flatMap((literal) =>
    [...literal.text.matchAll(/\{(\w+)\}/gu)].map((match) => match[1]),
  );
  const params = call.arguments[name === "rich" ? 2 : 1];
  // 参数是变量时交给单测与类型检查；m 可以先不给参数，显示处再代入
  if (params && !ts.isObjectLiteralExpression(params)) return [];
  if (!params && (name === "m" || name === "tm")) return [];
  const given = params?.properties.map((item) => item.name?.getText()) ?? [];
  const known = literals(call.arguments[0]).length > 0;
  return [
    ...holes.filter((hole) => !given.includes(hole)),
    ...given.filter((item) => known && !holes.includes(item)),
  ].map((item) => `${at(source, call)} ${item}`);
}

/** 给译者看的上下文：放在哪里，以及周围的代码。 */
function describe(node) {
  const place = [...enclosing(node)]
    .filter((name) => !/^(?:t|m|tm|rich)\(\)$/u.test(name))
    .slice(0, 3)
    .join(" < ");
  let line = node;
  while (
    line.parent &&
    line.parent.getText().length <= CONTEXT_CHARS &&
    !ts.isSourceFile(line.parent)
  )
    line = line.parent;
  return `${place} | ${line.getText().replace(/\s+/gu, " ").slice(0, CONTEXT_CHARS)}`;
}

/** 整个文件都是给作者看的说明。 */
const WHOLE_FILES = [
  "contracts/src/chapter-length.ts",
  "contracts/src/compaction.ts",
  "contracts/src/decisions.ts",
  "contracts/src/facts.ts",
  "contracts/src/quality.ts",
  "contracts/src/tool-target.ts",
  "store/src/projections.ts",
  "novel/src/review.ts",
  "academic/src/review.ts",
  "runtime/src/context/summary/turns.ts",
  "runtime/src/models/endpoints.ts",
  "runtime/src/tools/permissions.ts",
];

/** 只把错误交回模型的地方：工具实现与附件注入。 */
const MODEL_FACING = /^runtime\/src\/(?:tools\/|attachments\.ts)/u;

/** 抛错之外，这些函数、变量或属性里的文字也会显示给作者。 */
const SHOWN = {
  "academic/src/scenarios.ts": ["label"],
  "runtime/src/academic/intake.ts": [
    "ACADEMIC_DRAFT_FILES",
    "SCENARIO_L1_PROMPTS",
    "academicQuestionFor",
    "appendIntake()",
  ],
  "runtime/src/academic/workspace.ts": ["notice", "label"],
  "runtime/src/agents/custom.ts": ["parseAgentMarkdown()"],
  "runtime/src/agents/registry.ts": ["set()"],
  "runtime/src/budget/hard-limit.ts": ["message", "failure()"],
  "runtime/src/context/builder.ts": ["detail", "action"],
  "runtime/src/context/project.ts": ["sourcePath"],
  "runtime/src/coordinator/length.ts": ["UNFINISHED", "ensure"],
  "runtime/src/coordinator/product.ts": ["reason", "label"],
  "runtime/src/coordinator/quality.ts": ["reason", "failureOf", "finished()"],
  "runtime/src/coordinator/routing.ts": ["label"],
  "runtime/src/editor/checks.ts": ["message"],
  "runtime/src/export/docx.ts": ["assertFontName()"],
  "runtime/src/graph/interview.ts": ["push()"],
  "runtime/src/graph/simulate.ts": [],
  "runtime/src/graph/service.ts": ["warnings"],
  "runtime/src/host/compaction.ts": ["overflowMessage"],
  "runtime/src/host/pi-agent-host.ts": ["checkTerminal", "retryBrokenStream"],
  "runtime/src/latex/compiler.ts": ["progress()"],
  "runtime/src/latex/sanitize.ts": ["shown"],
  "runtime/src/latex/service.ts": [
    "emptyResult()",
    "skipped()",
    "progress()",
    "message",
    "unfinished",
  ],
  "runtime/src/latex/pdf-preview.ts": ["message"],
  "runtime/src/latex/synctex.ts": ["numberIn()"],
  "runtime/src/models/context-window.ts": ["reason", "message"],
  "runtime/src/models/providers.ts": ["finiteNonNegative()"],
  "runtime/src/models/redact.ts": ["replaceAll()"],
  "runtime/src/novel/draft.ts": ["DRAFT_FILES"],
  "runtime/src/novel/intake.ts": [
    "INTAKE_QUESTIONS",
    "questionFor",
    "appendIntake()",
  ],
  "runtime/src/projects/service.ts": ["title", "name"],
  "runtime/src/references/parse/index.ts": ["hint", "shown"],
  "runtime/src/references/shelf.ts": ["assign()"],
  "runtime/src/runs/dispatcher.ts": ["assertId()", "assertIdList()"],
  "runtime/src/runs/executor.ts": ["message"],
  "runtime/src/runs/host.ts": ["reason"],
  "runtime/src/runs/live.ts": ["reason"],
  "runtime/src/tools/project.ts": ["reason"],
};

/** 回给模型的说明、存进数据的名字、匹配用的词，虽在上面的范围里但不翻译。 */
const NOT_SHOWN =
  /请向用户解释并给出下一步建议|^章回节?$|^最大工具轮数$|^整理要点时不执行工具$/u;

const isShown = (file, names) => {
  if (names.some((name) => /^(?:error|warn|log)\(\)$/u.test(name)))
    return false;
  if (WHOLE_FILES.includes(file)) return true;
  if (SHOWN[file]?.some((name) => names.includes(name))) return true;
  return (
    !MODEL_FACING.test(file) &&
    names.some(
      (name) =>
        name === "throw" || /(?:Error|^super\(\)|^fail\(\))$/u.test(name),
    )
  );
};

/** 模板字符串与用 + 拼起来的句子写成同一种句式；其余节点返回 undefined。 */
function sentence(node) {
  if (ts.isStringLiteralLike(node)) return node.text;
  const parts = [];
  if (ts.isTemplateExpression(node)) {
    parts.push(node.head.text);
    for (const span of node.templateSpans) parts.push(null, span.literal.text);
  } else if (isConcat(node)) {
    const flatten = (item) => {
      if (isConcat(item)) {
        flatten(item.left);
        flatten(item.right);
      } else parts.push(ts.isStringLiteralLike(item) ? item.text : null);
    };
    flatten(node);
  } else return undefined;
  let index = 0;
  return parts.map((part) => part ?? `{${index++}}`).join("");
}
const isConcat = (node) =>
  ts.isBinaryExpression(node) &&
  node.operatorToken.kind === ts.SyntaxKind.PlusToken;

/** 占位符名字不同、其余相同的算同一句。 */
const shape = (key) => key.replace(/\{\w+\}/gu, "{}");

export function scanMessages(uiKeys) {
  const known = new Set(uiKeys.map(({ key }) => shape(key)));
  const messages = new Map();
  const add = (raw, where) => {
    const key = raw.trim();
    if (!HAN.test(key) || NOT_SHOWN.test(key) || known.has(shape(key))) return;
    messages.set(key, [...(messages.get(key) ?? []), where]);
  };
  for (const name of ["contracts", "runtime", "store", "novel", "academic"])
    for (const file of sourceFiles(`packages/${name}/src`)) {
      const source = parse(file);
      const visit = (node) => {
        if (ts.isImportDeclaration(node) || ts.isTypeNode(node)) return;
        const text = sentence(node);
        if (
          text !== undefined &&
          HAN.test(text) &&
          !isComparison(node) &&
          isShown(file.slice("packages/".length), [...enclosing(node)])
        )
          add(text, at(source, node));
        // 拼接里的各段已经并进整句，只继续看其中的表达式
        const literal = (child) =>
          isConcat(node) && (ts.isStringLiteralLike(child) || isConcat(child));
        ts.forEachChild(node, (child) => {
          if (!literal(child)) visit(child);
          else if (isConcat(child)) descend(child);
        });
      };
      const descend = (node) =>
        ts.forEachChild(node, (child) => {
          if (isConcat(child)) descend(child);
          else if (!ts.isStringLiteralLike(child)) visit(child);
        });
      visit(source);
    }
  // 工作流名与内置角色的说明写在资源文件里
  for (const name of ["novel", "academic"]) {
    const base = `packages/${name}`;
    for (const file of fs.readdirSync(path.join(ROOT, base, "workflows"))) {
      const where = `${base}/workflows/${file}`;
      add(
        JSON.parse(fs.readFileSync(path.join(ROOT, where), "utf8")).label ?? "",
        where,
      );
    }
    for (const agent of fs.readdirSync(path.join(ROOT, base, "agents"))) {
      const where = `${base}/agents/${agent}/AGENT.md`;
      const front = /^---\r?\n([\s\S]*?)\r?\n---/u.exec(
        fs.readFileSync(path.join(ROOT, where), "utf8"),
      );
      const { displayName, description } = YAML.parse(front?.[1] ?? "{}");
      add(displayName ?? "", where);
      add(description ?? "", where);
    }
  }
  return [...messages].map(([key, where]) => ({ key, where }));
}

const isComparison = (node) =>
  (ts.isBinaryExpression(node.parent) &&
    /^[!=]==?$/u.test(node.parent.operatorToken.getText())) ||
  ts.isCaseClause(node.parent);

export function collectKeys() {
  const { keys: ui, roles } = scanDesktop();
  return {
    ui,
    messages: scanMessages(ui).filter(({ key }) => !roles.includes(key)),
  };
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  const json = JSON.stringify(collectKeys(), null, 2);
  if (process.argv[2]) fs.writeFileSync(process.argv[2], `${json}\n`);
  else console.log(json);
}
