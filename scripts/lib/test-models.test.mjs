import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { usesTestModel, writeTestModelOverrides } from "./test-models.mjs";

const dirs = [];
const folder = () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "wordhub-models-"));
  dirs.push(dir);
  return path.join(dir, "项目");
};
const overrides = (dir) => path.join(dir, ".wordhub", "agent-models.json");
afterEach(async () => {
  vi.unstubAllEnvs();
  for (const dir of dirs.splice(0))
    await fs.promises.rm(dir, { recursive: true, force: true });
});

describe("测试模型覆盖", () => {
  it("默认把所有子代理（含学术调研）指向测试渠道", () => {
    vi.stubEnv("WORDHUB_TEST_FULL_MODELS", "");
    vi.stubEnv("WORDHUB_TEST_BASE_URL", "https://relay.example.com");
    vi.stubEnv("WORDHUB_TEST_API_KEY", "fake-key-0123456789");
    vi.stubEnv("WORDHUB_TEST_MODEL", "");
    vi.stubEnv("WORDHUB_TEST_API", "");
    const dir = folder();
    expect(writeTestModelOverrides(dir)).toBe(true);
    const config = JSON.parse(fs.readFileSync(overrides(dir), "utf8"));
    expect(Object.keys(config).sort()).toEqual([
      "editor",
      "observer",
      "planner",
      "researcher",
      "reviewer",
      "writer",
    ]);
    for (const ref of Object.values(config))
      expect(ref).toMatchObject({
        provider: "test-channel",
        id: "claude-haiku-5-5",
      });
    expect(config.researcher.reasoning).toBe("high");
  });

  it("覆盖了产品里的每一个内置角色", () => {
    const dir = folder();
    writeTestModelOverrides(dir, { id: "test-channel", model: "m" });
    const config = JSON.parse(fs.readFileSync(overrides(dir), "utf8"));
    for (const kind of ["novel", "academic"])
      for (const name of fs.readdirSync(
        new URL(`../../packages/${kind}/agents`, import.meta.url),
      ))
        expect(config).toHaveProperty(name);
  });

  it("WORDHUB_TEST_FULL_MODELS=1 时不覆盖，沿用产品默认", () => {
    vi.stubEnv("WORDHUB_TEST_FULL_MODELS", "1");
    const dir = folder();
    expect(usesTestModel()).toBe(false);
    expect(writeTestModelOverrides(dir)).toBe(false);
    expect(fs.existsSync(overrides(dir))).toBe(false);
  });
});
