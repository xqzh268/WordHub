import { spawnSync } from "node:child_process";
import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const SEMVER_RE =
  /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-((?:0|[1-9]\d*|\d*[a-zA-Z-][0-9a-zA-Z-]*)(?:\.(?:0|[1-9]\d*|\d*[a-zA-Z-][0-9a-zA-Z-]*))*))?$/;

const DEP_SECTIONS = [
  "dependencies",
  "devDependencies",
  "optionalDependencies",
];

export function parseSemver(input) {
  if (typeof input !== "string") {
    throw new Error(`无效版本号: ${String(input)}`);
  }
  const cleaned = input.trim().replace(/^v/i, "");
  if (!SEMVER_RE.test(cleaned)) {
    throw new Error(
      `版本号 "${input}" 不符合 SemVer 规范（例如 0.1.0 或 0.1.0-alpha.1）`,
    );
  }
  return cleaned;
}

export async function collectWorkspacePackages(rootDir) {
  const entries = [{ relPath: "package.json", lockKey: "" }];
  for (const parent of ["apps", "packages"]) {
    const parentDir = path.join(rootDir, parent);
    const children = await fs
      .readdir(parentDir, { withFileTypes: true })
      .catch(() => []);
    for (const child of children.sort((a, b) => a.name.localeCompare(b.name))) {
      if (!child.isDirectory()) continue;
      const pkgFile = path.join(parentDir, child.name, "package.json");
      try {
        await fs.access(pkgFile);
        entries.push({
          relPath: path.posix.join(parent, child.name, "package.json"),
          lockKey: path.posix.join(parent, child.name),
        });
      } catch {
        // 忽略不含 package.json 的目录
      }
    }
  }
  return entries;
}

function defaultRunNpmLock(rootDir) {
  const cmd = process.platform === "win32" ? "npm.cmd" : "npm";
  const result = spawnSync(
    cmd,
    ["install", "--package-lock-only", "--ignore-scripts"],
    {
      cwd: rootDir,
      stdio: "inherit",
      shell: process.platform === "win32",
    },
  );
  if (result.status !== 0) {
    throw new Error(
      `更新 package-lock.json 失败（退出码 ${result.status ?? "unknown"}）`,
    );
  }
}

export async function syncVersions({
  rootDir,
  version,
  updateLock = true,
  runNpmLock = defaultRunNpmLock,
}) {
  const cleanVersion = parseSemver(version);
  const packages = await collectWorkspacePackages(rootDir);
  const updatedFiles = [];

  for (const entry of packages) {
    const absPath = path.join(rootDir, entry.relPath);
    const raw = await fs.readFile(absPath, "utf8");
    const json = JSON.parse(raw);
    json.version = cleanVersion;
    for (const section of DEP_SECTIONS) {
      const deps = json[section];
      if (!deps || typeof deps !== "object") continue;
      for (const name of Object.keys(deps)) {
        if (name.startsWith("@wordhub/")) {
          deps[name] = cleanVersion;
        }
      }
    }
    await fs.writeFile(absPath, `${JSON.stringify(json, null, 2)}\n`, "utf8");
    updatedFiles.push(entry.relPath);
  }

  if (updateLock) {
    try {
      await fs.access(path.join(rootDir, "package-lock.json"));
      runNpmLock(rootDir);
      updatedFiles.push("package-lock.json");
    } catch (error) {
      if (error?.code !== "ENOENT") throw error;
    }
  }

  return { version: cleanVersion, updatedFiles };
}

export async function checkVersions({ rootDir, tag } = {}) {
  const packages = await collectWorkspacePackages(rootDir);
  const errors = [];
  const files = [];

  let rootVersion = "";
  for (const entry of packages) {
    const absPath = path.join(rootDir, entry.relPath);
    const json = JSON.parse(await fs.readFile(absPath, "utf8"));
    files.push(entry.relPath);
    let parsed = "";
    try {
      parsed = parseSemver(json.version);
    } catch (error) {
      errors.push(`${entry.relPath}: ${error.message}`);
      continue;
    }
    if (entry.lockKey === "") {
      rootVersion = parsed;
    } else if (rootVersion && parsed !== rootVersion) {
      errors.push(
        `${entry.relPath}: version="${parsed}" 与根 package.json ("${rootVersion}") 不一致`,
      );
    }
    for (const section of DEP_SECTIONS) {
      const deps = json[section];
      if (!deps || typeof deps !== "object") continue;
      for (const [name, depVersion] of Object.entries(deps)) {
        if (
          name.startsWith("@wordhub/") &&
          rootVersion &&
          depVersion !== rootVersion
        ) {
          errors.push(
            `${entry.relPath}: ${section}.${name}="${depVersion}" 与期望版本 "${rootVersion}" 不一致`,
          );
        }
      }
    }
  }

  const lockPath = path.join(rootDir, "package-lock.json");
  try {
    const lock = JSON.parse(await fs.readFile(lockPath, "utf8"));
    if (rootVersion && lock.version !== rootVersion) {
      errors.push(
        `package-lock.json: 顶层 version="${lock.version}" 与 "${rootVersion}" 不一致`,
      );
    }
    for (const entry of packages) {
      const lockPkg = lock.packages?.[entry.lockKey];
      if (!lockPkg) {
        errors.push(`package-lock.json: 缺少 packages["${entry.lockKey}"]`);
        continue;
      }
      if (rootVersion && lockPkg.version !== rootVersion) {
        errors.push(
          `package-lock.json: packages["${entry.lockKey}"].version="${lockPkg.version}" 与 "${rootVersion}" 不一致`,
        );
      }
      for (const section of DEP_SECTIONS) {
        const deps = lockPkg[section];
        if (!deps || typeof deps !== "object") continue;
        for (const [name, depVersion] of Object.entries(deps)) {
          if (
            name.startsWith("@wordhub/") &&
            rootVersion &&
            depVersion !== rootVersion
          ) {
            errors.push(
              `package-lock.json: packages["${entry.lockKey}"].${section}.${name}="${depVersion}" 与 "${rootVersion}" 不一致`,
            );
          }
        }
      }
    }
  } catch (error) {
    if (error?.code !== "ENOENT") {
      errors.push(`package-lock.json 读取失败: ${error.message}`);
    }
  }

  if (tag) {
    const normalizedTag = tag.trim().replace(/^refs\/tags\//, "");
    if (!normalizedTag.startsWith("v")) {
      errors.push(`Git tag "${normalizedTag}" 必须以 v 开头`);
    } else {
      const tagVersion = normalizedTag.slice(1);
      if (rootVersion && tagVersion !== rootVersion) {
        errors.push(
          `Git tag "${normalizedTag}" 与 package.json 版本 "${rootVersion}" 不一致`,
        );
      }
    }
  }

  return {
    ok: errors.length === 0,
    version: rootVersion,
    errors,
    files,
  };
}

function parseCliArgs(argv) {
  let check = false;
  let noLock = false;
  let tag;
  let versionArg;
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--check") {
      check = true;
    } else if (arg === "--no-lock") {
      noLock = true;
    } else if (arg === "--tag") {
      tag = argv[++i];
    } else if (arg.startsWith("--tag=")) {
      tag = arg.slice("--tag=".length);
    } else if (!arg.startsWith("-")) {
      versionArg = arg;
    } else {
      throw new Error(`未知参数: ${arg}`);
    }
  }
  return { check, noLock, tag, versionArg };
}

async function main() {
  const rootDir = path.resolve(
    path.dirname(fileURLToPath(import.meta.url)),
    "..",
  );
  const { check, noLock, tag, versionArg } = parseCliArgs(
    process.argv.slice(2),
  );

  if (check) {
    const result = await checkVersions({ rootDir, tag });
    if (!result.ok) {
      console.error("版本一致性检查失败：");
      for (const err of result.errors) console.error(`  - ${err}`);
      process.exitCode = 1;
      return;
    }
    console.log(
      `PASS: 版本 ${result.version} 在 ${result.files.length} 个 workspace 包与 lockfile 中一致${tag ? `（tag: ${tag}）` : ""}`,
    );
    return;
  }

  if (!versionArg) {
    console.error(
      "用法: node scripts/release-version.mjs <version> [--no-lock] | --check [--tag <tag>]",
    );
    process.exitCode = 1;
    return;
  }

  const { version, updatedFiles } = await syncVersions({
    rootDir,
    version: versionArg,
    updateLock: !noLock,
  });
  console.log(`已将以下文件同步至版本 ${version}:`);
  for (const file of updatedFiles) console.log(`  - ${file}`);
  console.log("\n下一步发布命令：");
  console.log(`  git add ${updatedFiles.join(" ")}`);
  console.log(`  git commit -m "chore(release): v${version}"`);
  console.log(`  git tag v${version}`);
  console.log("  git push origin main --follow-tags");
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href
) {
  main().catch((error) => {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  });
}
