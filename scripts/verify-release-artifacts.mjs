import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import YAML from "yaml";

const DEFAULT_OWNER = "xqzh268";
const DEFAULT_REPO = "WordHub";

function hashFileStream(filePath, algorithm, encoding) {
  return new Promise((resolve, reject) => {
    const hash = createHash(algorithm);
    const stream = createReadStream(filePath);
    stream.on("data", (chunk) => hash.update(chunk));
    stream.on("end", () => resolve(hash.digest(encoding)));
    stream.on("error", reject);
  });
}

async function assertNonEmptyFile(filePath, label, errors) {
  try {
    const stat = await fs.stat(filePath);
    if (!stat.isFile() || stat.size <= 0) {
      errors.push(`${label} 不是非空文件: ${filePath}`);
      return null;
    }
    return stat;
  } catch {
    errors.push(`缺少发布产物 ${label}: ${filePath}`);
    return null;
  }
}

export async function verifyReleaseArtifacts(options = {}) {
  const rootDir =
    options.rootDir ??
    path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
  const releaseDir = options.releaseDir ?? path.join(rootDir, "release");
  let expectedVersion = options.expectedVersion;
  if (!expectedVersion) {
    const rootPkg = JSON.parse(
      await fs.readFile(path.join(rootDir, "package.json"), "utf8"),
    );
    expectedVersion = rootPkg.version;
  }
  const expectedOwner = options.expectedOwner ?? DEFAULT_OWNER;
  const expectedRepo = options.expectedRepo ?? DEFAULT_REPO;

  const setupName = `WordHub-${expectedVersion}-win-x64-setup.exe`;
  const blockmapName = `${setupName}.blockmap`;
  const zipName = `WordHub-${expectedVersion}-win-x64.zip`;

  const setupPath = path.join(releaseDir, setupName);
  const blockmapPath = path.join(releaseDir, blockmapName);
  const zipPath = path.join(releaseDir, zipName);
  const latestYmlPath = path.join(releaseDir, "latest.yml");
  const unpackedExePath = path.join(releaseDir, "win-unpacked", "WordHub.exe");
  const appUpdateYmlPath = path.join(
    releaseDir,
    "win-unpacked",
    "resources",
    "app-update.yml",
  );

  const errors = [];
  const setupStat = await assertNonEmptyFile(setupPath, setupName, errors);
  await assertNonEmptyFile(blockmapPath, blockmapName, errors);
  await assertNonEmptyFile(zipPath, zipName, errors);
  const latestStat = await assertNonEmptyFile(
    latestYmlPath,
    "latest.yml",
    errors,
  );
  await assertNonEmptyFile(unpackedExePath, "win-unpacked/WordHub.exe", errors);
  const appUpdateStat = await assertNonEmptyFile(
    appUpdateYmlPath,
    "win-unpacked/resources/app-update.yml",
    errors,
  );

  if (latestStat && setupStat) {
    try {
      const latest = YAML.parse(await fs.readFile(latestYmlPath, "utf8"));
      if (latest?.version !== expectedVersion) {
        errors.push(
          `latest.yml version="${latest?.version}" 与期望 "${expectedVersion}" 不一致`,
        );
      }
      if (latest?.path !== setupName) {
        errors.push(
          `latest.yml path="${latest?.path}" 与期望 "${setupName}" 不一致`,
        );
      }
      const firstFile = Array.isArray(latest?.files) ? latest.files[0] : null;
      if (firstFile?.url !== setupName) {
        errors.push(
          `latest.yml files[0].url="${firstFile?.url}" 与期望 "${setupName}" 不一致`,
        );
      }
      if (firstFile?.size != null && firstFile.size !== setupStat.size) {
        errors.push(
          `latest.yml files[0].size=${firstFile.size} 与文件实际大小 ${setupStat.size} 不一致`,
        );
      }
      const actualSha512 = await hashFileStream(setupPath, "sha512", "base64");
      if (latest?.sha512 !== actualSha512) {
        errors.push("latest.yml sha512 与安装包实际 SHA-512 摘要不匹配");
      }
      if (firstFile?.sha512 && firstFile.sha512 !== actualSha512) {
        errors.push(
          "latest.yml files[0].sha512 与安装包实际 SHA-512 摘要不匹配",
        );
      }
    } catch (error) {
      errors.push(`latest.yml 解析失败: ${error.message}`);
    }
  }

  if (appUpdateStat) {
    try {
      const appUpdate = YAML.parse(await fs.readFile(appUpdateYmlPath, "utf8"));
      if (appUpdate?.provider !== "github") {
        errors.push(
          `app-update.yml provider="${appUpdate?.provider}"，期望为 "github"`,
        );
      }
      if (appUpdate?.owner !== expectedOwner) {
        errors.push(
          `app-update.yml owner="${appUpdate?.owner}"，期望为 "${expectedOwner}"`,
        );
      }
      if (appUpdate?.repo !== expectedRepo) {
        errors.push(
          `app-update.yml repo="${appUpdate?.repo}"，期望为 "${expectedRepo}"`,
        );
      }
    } catch (error) {
      errors.push(`app-update.yml 解析失败: ${error.message}`);
    }
  }

  if (errors.length > 0) {
    throw new Error(`发布产物校验失败:\n- ${errors.join("\n- ")}`);
  }

  const checksumTargets = [setupName, blockmapName, zipName, "latest.yml"];
  const lines = [];
  for (const name of checksumTargets) {
    const digest = await hashFileStream(
      path.join(releaseDir, name),
      "sha256",
      "hex",
    );
    lines.push(`${digest}  ${name}`);
  }
  const checksumFile = path.join(releaseDir, "SHA256SUMS.txt");
  await fs.writeFile(checksumFile, `${lines.join("\n")}\n`, "utf8");

  return {
    ok: true,
    version: expectedVersion,
    files: checksumTargets,
    checksumFile,
  };
}

async function main() {
  const result = await verifyReleaseArtifacts();
  console.log(
    `PASS: 发布产物校验通过 (${result.version})，已生成 ${result.checksumFile}`,
  );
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
