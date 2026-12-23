# 打包、发版与自动更新说明

## Windows x64 发行路线

每个版本在同一条 [GitHub Release](https://github.com/xqzh268/WordHub/releases) 中同时提供 NSIS 安装包和免安装 ZIP。默认推荐安装版，方便长期使用和持续更新。

| 发行形式 | 适用场景 | 发现新版后 |
| --- | --- | --- |
| NSIS 安装版（默认） | 日常写作、长期维护 | 用户点击下载，完成后选择「重启并安装」 |
| ZIP 免安装版 | 快速体验、临时测试 | 从 Release 下载新版，退出旧版后解压到新目录，核对项目和设置后再清理旧目录 |

### 分阶段安排

1. **Alpha 阶段**保留双包发布，优先完善论文写作、Agent 协作和 LaTeX。沿用 GitHub Releases 检查更新，ZIP 保持手动升级。
2. **正式推广前**计划配置 Windows 代码签名，在干净的 Windows 环境验证首次安装、旧版覆盖升级、数据保留和更新失败后的恢复。记录签名状态和实测结果。
3. **后续按需评估 ZIP 自动升级**。若用户有持续需求，再考虑独立更新程序。设计需覆盖下载校验、签名验证、退出主程序、备份和替换程序文件、启动失败回滚，避免覆盖用户数据。当前 ZIP 尚无此功能。

## 1. 发布流程（推荐通过 Git Tag 触发）

仓库内根目录与 `apps/desktop`、`packages/*` 共 7 个 workspace 包保持统一版本号。

1. 在 `main` 上确认待发布改动已经提交，选择尚未使用的版本号。以下以 `0.1.0-alpha.2` 为例，同步版本号并刷新锁文件。

```powershell
npm.cmd run release:version -- 0.1.0-alpha.2
```

2. 验证所有包与 lockfile 版本一致：

```powershell
npm.cmd run release:check
```

3. 提交版本变更并推送带 `v` 前缀的 Tag：

```powershell
git add package.json apps/desktop/package.json packages/*/package.json package-lock.json
git diff --cached --check
git commit -m "chore(release): v0.1.0-alpha.2"
git tag -a v0.1.0-alpha.2 -m "WordHub v0.1.0-alpha.2"
git push --atomic origin main refs/tags/v0.1.0-alpha.2
```

推送 `v*` 标签后，[Release 工作流](../.github/workflows/release.yml) 会自动执行：
- 校验 Tag 与所有 `package.json` / `package-lock.json` 版本号严格一致
- 先调用完整 [CI 工作流](../.github/workflows/ci.yml)（含全部 Electron 回归），未通过则不打包、不发布。偶发失败可在 Actions 中只重跑失败的任务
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

客户端在启动时或用户手动检查时查询 GitHub。发现新版后等待用户操作，不会静默下载或在退出时自动安装。使用 Alpha 版时，请在「设置 → 外观与关于 → 软件更新」确认已开启「接收预发布版」。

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

未配置证书时工作流生成未签名版本。Windows SmartScreen 可能对安装包和 ZIP 解压出的 EXE 显示警告。ZIP 无法保证避开检查，代码签名也不能保证消除所有提示。请从官方 Release 下载，核对发布者和文件来源。用 `Get-FileHash -Algorithm SHA256 -LiteralPath <文件路径>` 对照 `SHA256SUMS.txt` 可检查文件完整性，发布者身份需另行核验。

## 6. 发布后验收

- 分别检查 Release 工作流和同一提交的 CI 结果，记录失败项与复测情况。
- 确认 Release 标签、预发布标记、安装包、对应的 `.blockmap`、ZIP、`latest.yml` 和 `SHA256SUMS.txt`。核对更新清单的版本号、安装包名称、大小和 SHA-512。
- 用旧版客户端检查更新，记录当前版本、更新通道、发现的目标版本及安装形式。ZIP 验证手动下载入口，NSIS 单独验证下载、重启、升级后版本以及项目和设置是否保留。

在 [v0.1.0-alpha.1 发布](https://github.com/xqzh268/WordHub/actions/runs/49286212531)中，旧版 ZIP 客户端已联网发现从 `alpha.0` 到 `alpha.1` 的更新。此次未实测 NSIS 覆盖升级及失败恢复。
