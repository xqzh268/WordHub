import { mkdir, mkdtemp, readFile, rm, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  defaultAcademicConfig,
  loadAcademicConfig,
  saveAcademicConfig,
} from "./config.js";

let root: string;

beforeEach(async () => {
  root = await mkdtemp(path.join(tmpdir(), "wordhub-academic-config-"));
});

afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

describe("academic config", () => {
  it("returns defaults when .wordhub/academic.json does not exist", async () => {
    expect(await loadAcademicConfig(root)).toEqual(defaultAcademicConfig());
  });

  it("saves and preserves fields atomically", async () => {
    const mountDir = path.join(root, "repo");
    const saved = await saveAcademicConfig(root, {
      scenario: "patent",
      manuscriptDir: "docs/patent",
      mounts: [
        { id: "src", label: "主代码仓", path: mountDir, readonly: true },
      ],
      templatePath: "templates/patent.docx",
    });
    expect(saved).toEqual({
      schemaVersion: 1,
      scenario: "patent",
      manuscriptDir: "docs/patent",
      mounts: [
        {
          id: "src",
          label: "主代码仓",
          path: path.resolve(mountDir),
          readonly: true,
        },
      ],
      templatePath: "templates/patent.docx",
    });

    const updated = await saveAcademicConfig(root, {
      scenario: "thesis",
      templatePath: null,
    });
    expect(updated.scenario).toBe("thesis");
    expect(updated.manuscriptDir).toBe("docs/patent");
    expect(updated.mounts).toHaveLength(1);
    expect(updated.templatePath).toBeUndefined();

    const raw = JSON.parse(
      await readFile(path.join(root, ".wordhub", "academic.json"), "utf8"),
    );
    expect(raw.scenario).toBe("thesis");
  });

  it("rejects invalid scenario, unsafe manuscriptDir, and writable mounts", async () => {
    await expect(
      saveAcademicConfig(root, { scenario: "novel" as never }),
    ).rejects.toThrow();
    await expect(
      saveAcademicConfig(root, { manuscriptDir: "../outside" }),
    ).rejects.toThrow();
    await expect(
      saveAcademicConfig(root, { manuscriptDir: ".wordhub/drafts" }),
    ).rejects.toThrow();
    await expect(
      saveAcademicConfig(root, {
        mounts: [
          {
            id: "bad",
            label: "相对路径",
            path: "relative/path",
            readonly: true,
          },
        ],
      }),
    ).rejects.toThrow();
  });

  it("rejects symlinked .wordhub directory", async () => {
    const outside = await mkdtemp(path.join(tmpdir(), "wordhub-outside-"));
    try {
      const linkTarget = path.join(root, ".wordhub");
      try {
        await symlink(
          outside,
          linkTarget,
          process.platform === "win32" ? "junction" : "dir",
        );
      } catch {
        // 部分无权限环境无法创建符号链接时跳过该断言
        return;
      }
      await expect(loadAcademicConfig(root)).rejects.toThrow("符号链接");
      await expect(
        saveAcademicConfig(root, { scenario: "grant" }),
      ).rejects.toThrow("符号链接");
    } finally {
      await rm(outside, { recursive: true, force: true });
    }
  });

  it("rejects invalid JSON file on load", async () => {
    await mkdir(path.join(root, ".wordhub"), { recursive: true });
    const { writeFile } = await import("node:fs/promises");
    await writeFile(path.join(root, ".wordhub", "academic.json"), "{bad json");
    await expect(loadAcademicConfig(root)).rejects.toThrow("JSON");
  });
});
