import { createHash } from "node:crypto";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import YAML from "yaml";
import { verifyReleaseArtifacts } from "./verify-release-artifacts.mjs";

const tempDirs = [];

async function makeFixture({
  version = "0.1.0-alpha.0",
  tamperSha512 = false,
} = {}) {
  const rootDir = await fs.mkdtemp(
    path.join(os.tmpdir(), "wordhub-artifacts-test-"),
  );
  tempDirs.push(rootDir);
  const releaseDir = path.join(rootDir, "release");
  const resourcesDir = path.join(releaseDir, "win-unpacked", "resources");
  await fs.mkdir(resourcesDir, { recursive: true });
  await fs.writeFile(
    path.join(rootDir, "package.json"),
    JSON.stringify({ name: "wordhub", version }, null, 2),
  );

  const setupName = `WordHub-${version}-win-x64-setup.exe`;
  const setupBytes = Buffer.from("fake-nsis-installer-binary");
  const sha512 = tamperSha512
    ? "bad-sha512"
    : createHash("sha512").update(setupBytes).digest("base64");

  await fs.writeFile(path.join(releaseDir, setupName), setupBytes);
  await fs.writeFile(
    path.join(releaseDir, `${setupName}.blockmap`),
    Buffer.from("fake-blockmap"),
  );
  await fs.writeFile(
    path.join(releaseDir, `WordHub-${version}-win-x64.zip`),
    Buffer.from("fake-zip"),
  );
  await fs.writeFile(
    path.join(releaseDir, "win-unpacked", "WordHub.exe"),
    Buffer.from("fake-exe"),
  );
  await fs.writeFile(
    path.join(resourcesDir, "app-update.yml"),
    YAML.stringify({
      provider: "github",
      owner: "xqzh268",
      repo: "WordHub",
      updaterCacheDirName: "wordhub-updater",
    }),
  );
  await fs.writeFile(
    path.join(releaseDir, "latest.yml"),
    YAML.stringify({
      version,
      files: [{ url: setupName, sha512, size: setupBytes.length }],
      path: setupName,
      sha512,
      releaseDate: "2026-12-07T00:00:00.000Z",
    }),
  );

  return { rootDir, releaseDir, version, setupName };
}

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) await fs.rm(dir, { recursive: true, force: true });
  }
});

describe("verify-release-artifacts", () => {
  it("verifies valid release artifacts and generates SHA256SUMS.txt", async () => {
    const { rootDir, releaseDir, setupName } = await makeFixture();
    const result = await verifyReleaseArtifacts({ rootDir, releaseDir });
    expect(result.ok).toBe(true);
    expect(result.files).toContain(setupName);
    const sums = await fs.readFile(result.checksumFile, "utf8");
    expect(sums).toContain(`  ${setupName}`);
    expect(sums).toContain("  latest.yml");
    expect(sums.trim().split("\n")).toHaveLength(4);
  });

  it("rejects mismatched sha512 in latest.yml", async () => {
    const { rootDir, releaseDir } = await makeFixture({ tamperSha512: true });
    await expect(
      verifyReleaseArtifacts({ rootDir, releaseDir }),
    ).rejects.toThrow(/SHA-512/);
  });
});
