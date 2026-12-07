# 打包、发版与自动更新说明

本文说明文枢（WordHub）基于 GitHub Releases 的打包发布流水线（Windows x64）与应用内自动更新机制。

## 1. 发布流程（推荐通过 Git Tag 触发）

仓库内根目录与 `apps/desktop`、`packages/*` 共 7 个 workspace 包保持统一版本号。

1. 同步版本号并刷新 `package-lock.json`：

```powershell
npm run release:version -- 0.1.0-alpha.1
```

2. 验证所有包与 lockfile 版本一致：

```powershell
npm run release:check
```

3. 提交版本变更并推送带 `v` 前缀的 Tag：

```powershell
git add package.json apps/desktop/package.json packages/*/package.json package-lock.json
git commit -m "chore(release): v0.1.0-alpha.1"
git tag v0.1.0-alpha.1
git push origin main --follow-tags
```

推送 `v*` 标签后，[Release 工作流](../.github/workflows/release.yml) 会自动执行：
- 校验 Tag 与所有 `package.json` / `package-lock.json` 版本号严格一致
- 运行 schema 校验、typecheck、lint、单元测试与 faux/store 门禁
- 执行 `npm run dist:win` 生成 Windows x64 安装包（NSIS + `.blockmap` + ZIP + `latest.yml`）
- 执行 `npm run release:verify` 校验 `latest.yml` SHA-512 与 `app-update.yml` 并生成 `SHA256SUMS.txt`
- 使用 `WORDHUB_SMOKE_EXE=release/win-unpacked/WordHub.exe npm run test:desktop` 冒烟验证真实打包产物
- 上传产物并创建 GitHub Release（版本号含 `-alpha` / `-beta` / `-rc` 等预发布标识时自动标记为 `Pre-release` 且不设为 `Latest`；正式版本号自动设为 `Latest`）

## 2. 手动触发（Draft / 演练构建）

在 GitHub Actions 的 **Release** 工作流中点击 **Run workflow**，可按需选择：
- `draft: true`：创建草稿 Release，确认附件与说明后再手动点发布
- `prerelease`: `auto`（按版本号自动判定）/ `true` / `false`
- `skip_publish: true`：仅完成门禁、打包、产物校验与冒烟测试，产物留在 Workflow Artifacts 中，不创建 GitHub Release

## 3. 本地打包与校验命令

```powershell
npm run dist:win
npm run release:verify
$env:WORDHUB_SMOKE_EXE = "release/win-unpacked/WordHub.exe"
npm run test:desktop
Remove-Item Env:WORDHUB_SMOKE_EXE -ErrorAction SilentlyContinue
```

`dist:win` 已固定 `--publish never`，本地不会误触发上传到 GitHub；产物位于 `release/`，打包目录同时包含 `win-unpacked/resources/app-update.yml`。

## 4. 应用内自动更新机制

- **更新源**：`electron-builder.yml` 配置 `github` 发布源（`xqzh268/WordHub`），打包生成的 `app-update.yml` 随安装版一起分发，客户端通过 `electron-updater` 读取 GitHub Release 中的 `latest.yml` 与 `.blockmap`（支持增量差量下载与 SHA-512 校验）。
- **安装形态识别**：
  - **安装版（NSIS）**：通过安装目录中的 `Uninstall WordHub.exe` 识别，支持应用内检查、手动触发下载进度展示，并在用户点击「重启并安装」前先停止后台 `PiWorkerHost` 进程，避免文件占用。若有写作任务正在运行，会阻止重启直到完成或中止。
  - **便携版（ZIP）**：可正常检查新版本并查看更新说明，但禁用应用内覆盖安装，引导前往 GitHub Releases 下载新版。
  - **开发模式**：不自动连接 GitHub 拉取更新，设置页禁用在线检查。
- **通道与偏好**：在「设置 → 外观与关于 → 软件更新」可切换「启动时自动检查更新」与「接收预发布版（alpha / beta）更新」（默认按当前应用版本是否为预发布版初始化，保存在用户数据目录 `update-prefs.json`）。启动静默检查仅在打包且非 `WORDHUB_MOCK` / `WORDHUB_DEMO` 环境下延迟执行，离线失败不会打扰用户。

## 5. 可选 Windows 代码签名

如果后续配置了 Windows 代码签名证书，在 GitHub 仓库 Secrets 中添加：
- `WIN_CSC_LINK`：代码签名证书（Base64 或 URL）
- `WIN_CSC_KEY_PASSWORD`：证书密码

未配置时自动以未签名方式构建；Windows SmartScreen 首次运行未签名安装包可能会给出未知发布者提示，用户可结合 `SHA256SUMS.txt` 验证后运行。
