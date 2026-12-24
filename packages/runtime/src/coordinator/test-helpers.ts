import { mkdtemp, mkdir, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { createModels } from "@earendil-works/pi-ai";
import {
  fauxAssistantMessage,
  fauxProvider,
  fauxToolCall,
} from "@earendil-works/pi-ai/providers/faux";
import { createRunExecutor } from "../runs/executor.js";
import type { ExecutorOptions } from "../runs/executor-types.js";

export async function fixture(
  response: Parameters<
    ReturnType<typeof fauxProvider>["setResponses"]
  >[0][number],
  {
    checkLatex,
    summarizeMock,
    root: existingRoot,
    ...options
  }: {
    tokensPerSecond?: number;
    checkLatex?: ExecutorOptions["checkLatex"];
    summarizeMock?: boolean;
    /** 沿用已有目录，模拟重启。 */
    root?: string;
  } = {},
) {
  const root =
    existingRoot ?? (await mkdtemp(path.join(os.tmpdir(), "wordhub-m3-")));
  const project = path.join(root, "长安夜");
  await mkdir(path.join(project, ".wordhub/bible"), { recursive: true });
  await mkdir(path.join(project, "chapters"), { recursive: true });
  await writeFile(
    path.join(project, ".wordhub/bible/bible.md"),
    "裴照是左撇子。他惯用横刀。",
    "utf8",
  );

  const faux = fauxProvider({
    provider: "deepseek",
    models: [
      { id: "deepseek-flash", reasoning: true },
      { id: "deepseek-v4-pro", reasoning: true },
    ],
    ...options,
  });
  faux.setResponses(Array.from({ length: 100 }, () => response));
  const models = createModels();
  models.setProvider(faux.provider);
  const messages: Record<string, unknown>[] = [];
  const executor = createRunExecutor({
    storageRoot: path.join(root, "store"),
    workspaceRoot: process.cwd(),
    mockModels: models,
    checkLatex,
    summarizeMock,
    post: (message) => messages.push(message),
  });
  await executor.ready;
  return { root, project, messages, executor };
}

export async function waitFor(predicate: () => boolean, timeoutMs = 30000) {
  const deadline = Date.now() + timeoutMs;
  while (!predicate()) {
    if (Date.now() > deadline) throw new Error("M3运行超时");
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

/** 写手节点先按指令里的章号写一次稿；其余情况返回 undefined，由各测试自己决定怎么答。 */
export function writerDraft(context: {
  messages: readonly { role: string }[];
}) {
  const text = JSON.stringify(context.messages);
  const chapter = /写(第.章)/u.exec(text)?.[1];
  if (
    !chapter ||
    !text.includes("任务角色：write") ||
    context.messages.some((message) => message.role === "toolResult")
  )
    return undefined;
  return fauxAssistantMessage(
    fauxToolCall("doc_write", {
      path: `chapters/${chapter}.md`,
      content: "更鼓三声。",
    }),
    { stopReason: "toolUse" },
  );
}
