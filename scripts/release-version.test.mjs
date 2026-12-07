import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  checkVersions,
  parseSemver,
  syncVersions,
} from "./release-version.mjs";

const tempDirs = [];

async function createSampleWorkspace(version = "0.1.0-alpha.0") {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "wordhub-ver-test-"));
  tempDirs.push(dir);
  await fs.mkdir(path.join(dir, "apps", "desktop"), { recursive: true });
  await fs.mkdir(path.join(dir, "packages", "contracts"), { recursive: true });
  await fs.mkdir(path.join(dir, "packages", "runtime"), { recursive: true });

  await fs.writeFile(
    path.join(dir, "package.json"),
    JSON.stringify({ name: "wordhub", version }, null, 2),
  );
  await fs.writeFile(
    path.join(dir, "apps", "desktop", "package.json"),
    JSON.stringify(
      {
        name: "@wordhub/desktop",
        version,
        dependencies: { "@wordhub/contracts": version },
      },
      null,
      2,
    ),
  );
  await fs.writeFile(
    path.join(dir, "packages", "contracts", "package.json"),
    JSON.stringify({ name: "@wordhub/contracts", version }, null, 2),
  );
  await fs.writeFile(
    path.join(dir, "packages", "runtime", "package.json"),
    JSON.stringify(
      {
        name: "@wordhub/runtime",
        version,
        dependencies: { "@wordhub/contracts": version },
      },
      null,
      2,
    ),
  );
  await fs.writeFile(
    path.join(dir, "package-lock.json"),
    JSON.stringify(
      {
        name: "wordhub",
        version,
        lockfileVersion: 3,
        packages: {
          "": { version },
          "apps/desktop": {
            version,
            dependencies: { "@wordhub/contracts": version },
          },
          "packages/contracts": { version },
          "packages/runtime": {
            version,
            dependencies: { "@wordhub/contracts": version },
          },
        },
      },
      null,
      2,
    ),
  );
  return dir;
}

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) await fs.rm(dir, { recursive: true, force: true });
  }
});

describe("release-version", () => {
  it("validates semver strings and strips optional v prefix", () => {
    expect(parseSemver("v0.1.0-alpha.1")).toBe("0.1.0-alpha.1");
    expect(parseSemver("1.2.3")).toBe("1.2.3");
    expect(() => parseSemver("0.1")).toThrow();
    expect(() => parseSemver("0.1.0-")).toThrow();
    expect(() => parseSemver("01.2.3")).toThrow();
  });

  it("checks matching workspace versions and tag", async () => {
    const dir = await createSampleWorkspace("0.1.0-alpha.0");
    const ok = await checkVersions({ rootDir: dir, tag: "v0.1.0-alpha.0" });
    expect(ok.ok).toBe(true);
    expect(ok.version).toBe("0.1.0-alpha.0");

    const badTag = await checkVersions({ rootDir: dir, tag: "v0.1.0-alpha.1" });
    expect(badTag.ok).toBe(false);
    expect(badTag.errors[0]).toContain("Git tag");
  });

  it("syncs all workspace packages and internal dependencies", async () => {
    const dir = await createSampleWorkspace("0.1.0-alpha.0");
    const runNpmLock = vi.fn(async () => undefined);
    const synced = await syncVersions({
      rootDir: dir,
      version: "v0.2.0-rc.1",
      updateLock: true,
      runNpmLock: () => {
        runNpmLock();
      },
    });
    expect(synced.version).toBe("0.2.0-rc.1");
    expect(runNpmLock).toHaveBeenCalledTimes(1);

    const desktopPkg = JSON.parse(
      await fs.readFile(
        path.join(dir, "apps", "desktop", "package.json"),
        "utf8",
      ),
    );
    expect(desktopPkg.version).toBe("0.2.0-rc.1");
    expect(desktopPkg.dependencies["@wordhub/contracts"]).toBe("0.2.0-rc.1");

    // package-lock 未同步时 checkVersions 必须能抓出不一致
    const mismatch = await checkVersions({ rootDir: dir });
    expect(mismatch.ok).toBe(false);
    expect(
      mismatch.errors.some((item) => item.includes("package-lock.json")),
    ).toBe(true);
  });
});
