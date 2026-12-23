import { mkdtemp, open, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { replaceFile } from "./replace-file.js";

const dirs: string[] = [];
const setup = async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "wordhub-replace-"));
  dirs.push(dir);
  const target = path.join(dir, "config.json");
  const temporary = path.join(dir, "config.tmp");
  await writeFile(target, "旧");
  await writeFile(temporary, "新");
  return { target, temporary };
};
afterEach(async () => {
  await Promise.all(
    dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })),
  );
});

describe("原子替换文件", () => {
  it("目标被短暂占用时等待释放后替换成功", async () => {
    const { target, temporary } = await setup();
    const reader = await open(target, "r");
    setTimeout(() => void reader.close(), 150);
    await replaceFile(temporary, target);
    expect(await readFile(target, "utf8")).toBe("新");
  });

  it.runIf(process.platform === "win32")(
    "一直被占用时超时抛出原始错误，目标保持原样",
    async () => {
      const { target, temporary } = await setup();
      const reader = await open(target, "r");
      try {
        await expect(
          replaceFile(temporary, target, { timeoutMs: 100 }),
        ).rejects.toMatchObject({ code: "EPERM" });
      } finally {
        await reader.close();
      }
      expect(await readFile(target, "utf8")).toBe("旧");
    },
  );

  it.runIf(process.platform === "win32")(
    "重试前的核对抛错时放弃替换",
    async () => {
      const { target, temporary } = await setup();
      const reader = await open(target, "r");
      try {
        await expect(
          replaceFile(temporary, target, {
            beforeRetry: () => {
              throw new Error("内容已变化");
            },
          }),
        ).rejects.toThrow("内容已变化");
      } finally {
        await reader.close();
      }
      expect(await readFile(target, "utf8")).toBe("旧");
    },
  );

  it("其他错误立即抛出", async () => {
    const { target } = await setup();
    await expect(
      replaceFile(`${target}.missing`, target),
    ).rejects.toMatchObject({ code: "ENOENT" });
  });
});
