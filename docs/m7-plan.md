# M7 学术写作：范围与计划

更新日期：2026-12-03。依据：[research/domain-and-competitors.md](research/domain-and-competitors.md)、[research/documents-references.md](research/documents-references.md)、[M6计划](m6-plan.md)，以及对 [Papilot](https://github.com/PapilotAI/papilot) 和 [瀚海文助（USTC LaTeX 学术写作助手）](https://latex.ustc.edu.cn/hhwz/index.html) 的对照。

## 2026-12-03 路线回调（已确认）

M7.1 基础 LaTeX 工作台（Tectonic 下载校验、信任确认、日志过滤、编译、PDF.js 预览、SyncTeX 双向跳转、离线缓存错误识别）已完成并通过回归。经复盘，继续优先投入 LaTeX 专用深水区（操作系统级 TeX 沙箱、选区快捷改写、PDF 批注）偏离了文枢在学术写作中的核心差异化。现确认以下回调：

- **冻结 M7.1 后续 LaTeX 专项**：保留现有可用的 LaTeX 工作台，作为学术工作区右侧的可选模式标签页（`文稿` / `LaTeX`），暂不继续投入操作系统级 Tectonic 沙箱与纯 LaTeX 抛光（顺延至 M7.6+）。
- **核心路线转向三大能力**：
  1. **角色分工的多 Agent 学术协作**（学位论文 / 期刊会议论文 / 发明专利 / 基金申请书）；
  2. **工作区与代码仓库只读查阅（方式 C）**：既支持直接打开代码仓库并在受控文稿子目录（默认 `manuscript/`）内写入正文、代码只读，也支持向学术项目挂载一个或多个外部只读代码/实验目录；
  3. **既有 Word（`.docx`）模板检视与保版式填充**：读取用户现有的学校/机构 `.docx` 模板，保留封面、页眉页脚、页边距、样式和目录域，将多 Agent 产出的章节填充导出为新文档（绝不覆盖原模板）。
- **当前阶段状态**：M7.2 学术角色包与多 Agent 工作台、M7.3 只读代码/实验工作区、M7.4 Word 模板检视和填充已进入主分支。M7.5 转为真实毕业论文端到端验收，包含 LaTeX Agent 受控改稿、代码与实验依据台账、模板编译和最终 PDF 导出。
- **首个真实端到端验收目标**：毕业论文。使用真实代码仓与实验记录，多 Agent 协作撰写和质询，在 USTC LaTeX 模板中完成章节、编译并导出最终 PDF。验收开始前确认真实仓库版本、模板版本和学位类型。
- **调整后的阶段顺序**：M7.0（已完成）→ M7.1（基础可用，后续冻结）→ M7.2（已实现）→ M7.3（已实现）→ M7.4（已实现）→ **M7.5 真实毕业论文端到端验收，当前阶段** → M7.6+（LaTeX 操作系统沙箱、引用元数据增强、PDF 批注和 Overleaf 同步按需排期）。

## 已定约束（延续 2026-11-20）

- **场景**：做全场景学术写作，覆盖中文学位论文、发明专利申请、英文期刊/会议论文和基金申请书，不只做其中一种。
- **TeX 环境**：应用自行下载 Tectonic，装好就能用，不要求用户安装 TeX Live。用户本机已有 TeX Live 或 MiKTeX 的，后续可在设置里改用本机引擎（例如投稿模板必须用 biber 的情况）。
- **Overleaf 同步**：放到最后做。前期只支持导入和导出 zip。
- 原有约束照旧：本地优先；正文只能经受控写入落盘；代码库与挂载目录严格只读；只有用户确认过的事实和证据才能作为依据；每个阶段都要过单测、Electron e2e（含版面断言），关键里程碑跑真实模型验证，推送后看 CI，文档里如实写明未验证的部分。

## 两条交付轨道

不同场景最终交付的文件格式不同，不能全部用 LaTeX：

| 场景 | 真相源 | 交付 | 说明 |
|---|---|---|---|
| 中文学位论文 | 结构化 Markdown（`manuscript/`）；LaTeX 可选 | 既有学校 `.docx` 模板填充；可选 PDF | 多数高校学位论文以 Word 模板交付；也保留 `.tex` 模式用于 XeLaTeX/ctex 模板 |
| 英文期刊/会议 | 结构化 Markdown 或 `.tex` | PDF + 源码 zip 或 DOCX | IEEE、ACM、Elsevier、Springer、LNCS 等官方模板 |
| 发明专利申请 | 结构化 Markdown（与小说纸面同一套） | DOCX 和 PDF | 专利局提交的是 Word 或 PDF 文件。文本结构固定：权利要求书、说明书（技术领域、背景技术、发明内容、附图说明、具体实施方式）、摘要。段落编号为 [0001]，正文基本是纯文本，现有纸面加 DOCX 导出就能满足 |
| 基金申请书（NSFC 等） | 结构化 Markdown；LaTeX 作为可选 | 既有 `.docx` 模板填充；可选 PDF | 基金委信息系统使用 Word 模板。2026 版正文分为立项依据、研究内容、研究基础三部分，原则上不超过 30 页 |

因此 M7 以**多 Agent 结构化文档 + 代码库调研 + 既有 Word 模板填充**为主轨道（M7.2–M7.5），并保留 **LaTeX 轨道**（M7.1 已落地的编辑/编译/预览/SyncTeX 作为可选模式，进阶能力置于 M7.6+）。参考库、术语/论断台账与概念图谱两条轨道共用。

## 对照两个参考项目

| 来源 | 借鉴什么 | 落在哪个阶段 |
|---|---|---|
| Papilot（MIT） | 用 SyncTeX 把 PDF 位置映射到源码行；改动在 PDF 上前后对照，逐处接受或拒绝；每个任务隔离运行，接受后才写入；模板库按会议对应到模板 | M7.1、M7.6+ |
| 瀚海文助（许可证不明，只借鉴思路，不用代码） | 续写一次给三种风格；改写时保留 LaTeX 命令和公式；把编译日志和源码一起交给模型，返回带置信度的“查找→替换”，勾选后批量写回；英文语法逐处对比；按学科设写作规范；自定义动作带 `{{selection}}`、`{{before[-500:]}}` 这类占位符；快捷键 | M7.6+ |
| 文枢已有的能力 | 证据锚点、用户确认的事实、评审质询和裁决、不带路的评测、参考库、图谱 | M7.2–M7.5 |

**差异化**：两个参考项目都是“编辑器加 AI 动作”，都没有处理内容是否可信，也不擅长深度结合代码仓库和既有 Word 模板做多角色协同写作。文枢要做的是**角色分工协作**、**代码与实验证据溯源**、**引用真实性核查**、**论断台账**、**术语和符号一致性**、**模拟同行评审**，同时支持中文学位论文、专利、NSFC 与既有 `.docx` 模板保版式填充。

## 阶段

### M7.0 解耦与补债（前置，已完成）

项目类型已接入新建、链接和启动恢复。小说与学术项目分别保存为 `novel` 和 `academic`，旧描述符与旧数据库默认按小说读取。学术占位工作区可以切换项目和进入设置，小说运行入口会拒绝在学术项目中启动。`npm run test:project-kind:e2e` 覆盖类型选择、两次重启、跨类型切换和旧项目打开。

- **领域包**：小说的[项目类型声明](../packages/novel/src/project-type.ts)集中定义文档单元、Markdown 真相源、上下文层与预算、角色与工作流资源、评审清单及导出格式。角色与工作流仍可从调用方指定的工作区加载；各次运行独立读取工作流。质询工具和聊天卡片共用评审分类，导出菜单沿用 Word、UTF-8 文本、GB18030 文本的顺序。
- 领域包验收（2026-11-21）：510 项单测及 13 组 Electron 回归通过。Windows x64 解包版在仓库外启动，加载五个角色并完成模拟评审，另验证显式资源目录覆盖；可用 `node scripts/packaged-resources-e2e.mjs <WordHub.exe>` 复跑。真实 deepseek-flash 自建角色验收首轮因连接错误得到 9/12，整套重跑 12/12。
- 章节目录、规范文件名、旧稿章号识别、排序和可编辑路径已迁入 `@wordhub/novel`，由运行时和桌面共用。新章沿用中文规范名；聊天定位和导出沿用磁盘上的原文件名。列表可读 Markdown 和 TXT，纸面编辑限章节目录下的一级 Markdown 文件。
- 章节迁移本地验收（2026-11-20）：508 项单测及 13 组 Electron 回归通过，其中章节 13/13、纸面编辑 15/15、导出 15/15。已逐一对照重构前第 1 至 9999 章的规范文件名。上述 Electron 回归使用模拟模型。另以系统级密钥运行真实模型纸面验收（test:paper:live），4/4 通过：首次编辑保存、修订归属、写手读取作者改稿，以及只读提问保持正文完整。
- 已拆分渲染端的 ProviderSettings 与 Chat。服务商设置按列表、编辑表单和模型选择拆分；聊天区按消息类型和交互卡片拆分。2026-11-20 本地通过类型检查、桌面构建、501 项单测，以及 Electron 启动、版面和服务商设置回归。本次未运行真实模型验收。
- 2026-11-22 真实 DeepSeek Flash 验收通过。[M3](m3-progress.md) 四个场景全部完成。[M4](m4-progress.md) 修后全流程 20/20，第四章在同一条质询中引用第三、四章原文，识别老周死亡后的再次出场。M4.2 已核对真实上下文快照。M4.7 历史失败缺少原始错误事件，具体根因仍无法确认。
- **单次运行预算**已接入项目设置，默认无上限。用户按美元设置正数或关闭，从下一次新运行生效。对话、写作子任务、回退以及审批恢复共用该次运行的预留记录；纲领草稿经同一限额调用，额度不足时仍可使用本地模板。用量缺失时保留预留。图谱采访、推演、服务商连接测试有独立入口。
- 预算验收（2026-11-21）：520 项单测通过；原有 13 组 Electron 回归及新增预算专项通过。预算专项 6/6，含绕过界面估算的直接启动、工作流、模板回退、重启、放宽和清空。最终构建以 `npm run test:paper:live -- --with-budget` 验证真实 DeepSeek 模型，5/5 通过，包含预算预留与用量结算。该用例的 2 美元仅为临时项目测试上限。
- **验收**：小说的全部 e2e 回归通过，行为不变；新建项目时可以选择项目类型（这一阶段学术类型只有占位）。

### M7.1 LaTeX 工作台（基础能力已完成，后续专项冻结）

- 已完成：项目内 `.tex` 文件树、CodeMirror 6 源码编辑与哈希基线保存、Tectonic 0.17.0 下载/SHA-256 校验/取消/缓存管理、项目信任确认、日志敏感路径过滤与诊断跳转、PDF.js 预览、SyncTeX 双向跳转、离线缓存缺失识别。
- 定位调整：在学术工作区中作为右侧可选 `LaTeX` 模式保留（项目无 `manuscript/` 文稿且含 `.tex` 时自动切入），不再阻塞学术多 Agent、代码库查阅与 Word 模板轨道。操作系统级 Tectonic 沙箱与本机 TeX 引擎切换顺延至 M7.6+。

### M7.2 学术领域包与多 Agent 工作台（已进入主分支）

- 新增 `@wordhub/academic` 领域包，定义四大场景（`thesis` 学位论文、`paper` 期刊/会议论文、`patent` 发明专利申请、`grant` 基金申请书）、学术评审清单（证据与来源、引用真实性、术语与符号一致、论证与结构逻辑、格式与规范）、受控文稿目录规则（默认 `manuscript/`，与小说 `chapters/` 隔离）及工作流/角色元数据。
- 项目级 `.wordhub/academic.json` 配置：保存 `scenario`、`manuscriptDir`、`mounts` 与 `templatePath`（原子写入，拒绝符号链接）。
- 6 个内置学术角色：`planner`（纲领）、`researcher`（调研，只读）、`writer`（写手）、`editor`（编辑）、`reviewer`（评审）、`observer`（记录员），配套 `write-section` / `write-section-full` / `review-section` / `finalize-section` 四条工作流；写手与编辑写权限动态约束在 `${manuscriptDir}/**`，绝不写入代码文件或 `chapters/`。
- 解除学术项目的运行与界面闸门：启用三栏学术工作区（会话/角色栏 + 协作对话 + 右侧 `文稿` / `LaTeX` 切换面板），解锁参考库、概念图谱与模型/项目设置。
- **验收**：单测、schema 校验、桌面端版面与全套 Electron e2e（含 `project-kind-e2e`、`latex-ipc-e2e`、`synctex-e2e` 及小说回归）全部通过。

### M7.3 工作区与挂载代码库只读查阅（方式 C，已进入主分支）

- 同时支持两种打开方式：直接打开代码仓库作为学术项目（正文隔离写入可配置的 `manuscriptDir`，源码严格只读），以及挂载一个或多个外部只读目录（`mounts`：代码仓、实验数据、图表输出）。
- 提供受控只读工作区工具：`workspace.tree`、`workspace.search`、`workspace.readFile`（按行区间读取），内建 `.gitignore` / 二进制 / 大文件 / 符号链接越界保护，并与引用校验和证据锚点打通。
- 界面支持管理只读挂载目录与配置 `manuscriptDir`，并在调研/写手/评审上下文中展示工作区与挂载摘要。

### M7.4 既有 Word（`.docx`）模板检视、分层规划与保版式填充（已进入主分支）

- 检视用户现有的 `.docx` 模板：解析文档节结构、各级标题样式、封面/页眉页脚/目录域与占位章节。
- 学术分层规划（`planner`）：结合场景（学位论文/专利/基金/论文）、模板骨架与代码仓调研结论，生成可审阅的大纲与章节证据映射。
- 保版式 OOXML 填充导出：以原 `.docx` 模板为底版复制后定点替换/填充正文内容，保留原封面、页眉页脚、页边距、样式定义和域代码，不改动原模板文件。

### M7.5 毕业论文端到端真实验收（当前阶段）

- **前置约定**：确认真实毕业设计项目的仓库提交与未提交改动、实验结果目录、USTC 模板版本、学位类型、学位类别、盲审设置和文献处理方式。
- 使用真实模型跑通：学术项目只读挂载两个代码仓库和实验目录 → 纲领建立论断与证据台账 → 调研 Agent 为代码与实验记录提供路径/行号/版本锚点 → 写手和编辑在审批下修改 `chapters/**/*.tex` → 评审按证据台账质询 → 记录员归纳术语、论断与章节摘要 → 编译 USTC 模板 → 检查当前源码、引用、交叉引用和 PDF → 导出最终 PDF。
- `.docx` 模板端到端验收仍保留为 Word 交付轨道的单独验收，不作为这份 LaTeX 论文的输出路径。

### M7.6+ 暂缓与后续（原 LaTeX 专项及增强能力）

以下能力保留设计，待 M7.2–M7.5 跑通后再按需排期：

- **LaTeX 进阶**：操作系统级 Tectonic 文件系统沙箱（Windows AppContainer / 低完整性级别，macOS sandbox-exec）、本机 TeX Live / MiKTeX 切换、选区快捷动作（续写/改写/互译/自定义动作）、Agent 自动编译修复与 PDF 批注。Agent 经审批修改章节 `.tex` 的基础路径已并入 M7.5。
- **文献增强**：BibTeX / RIS / CSL-JSON 导入导出、用户同意联网后按 DOI/ISBN 补全元数据、撤稿检查、PDF 原样页码锚点阅读、Zotero 只读接入。
- **其他**：Overleaf 同步、更多期刊与学位模板、Word 所见即所得编辑器（SuperDoc）、OCR。

## M7.1 之前要做的 spike（限时 1 天）

| 项目 | Spike 结论 |
|---|---|
| bundle 下载 | Windows 首次编译和缓存离线重编已通过；国内其他地区的下载速度和失败率待测 |
| 中文字体 | Windows x64 Fandol 已编译并渲染检查；macOS 和字体覆盖待测 |
| BibTeX 与 biber | 通用 ctex 样例以 GB/T 7714—2025 样式使用 BibTeX 通过；biber 未找到可执行程序。ustcthesis 在更早的 LaTeX3 初始化处失败 |
| 二进制 | 0.17.0 三个平台资产的下载体积和 SHA-256 已核对；macOS 只做了静态检查，Gatekeeper 与实机编译待测 |
| SyncTeX | Node 探针在两页、多源样例中验证正向、反向和往返定位 |

已通过的通用 ctex、BibTeX 和 SyncTeX 项可进入 M7.1 基础工作台；下文列出的模板和平台缺口保留为明确兼容边界。

### 2026-11-22 发布包核查

下表记录 Tectonic 0.17.0 官方发布包的实际下载结果。三个包的本地 SHA-256 均与 GitHub Release API 返回的摘要吻合。计时来自同一台 Windows 机器的现有网络代理，每个平台取一次。[官方发布](https://github.com/tectonic-typesetting/tectonic/releases/tag/tectonic%400.17.0)

| 发布包 | 压缩字节数 | 下载耗时 | SHA-256 |
|---|---:|---:|---|
| Windows x64 MSVC | 21,060,223 | 8.59 秒 | `f61ce51f0b0ade1015b7de7ef368541c5424e9756ecbd0d7af97d6d48030845f` |
| macOS arm64 | 21,704,674 | 10.30 秒 | `a3f1cac7c5678f01661a92212f58480ae3b0634115d880dbc59e2953ded45667` |
| macOS x64 | 21,790,177 | 11.01 秒 | `7c90ef5b6ddb1eb1937e4337add5237b79338e4b9676459fa91187d24d6cdf80` |

Windows 包中只有 `tectonic.exe`，已在本机启动，Authenticode 检查为 `NotSigned`。arm64 Mach-O 带 ad-hoc 签名，x64 Mach-O 无代码签名。引擎管理应将版本和经过复核的摘要一起固定。macOS 两个包均在 Windows 上检查，Gatekeeper、中文字体和编译仍需相应架构的 macOS 验收。

本机访问官方 [v33 bundle 入口](https://relay.fullyjustified.net/default_bundle_v33.tar) 时重定向到 `data1b.fullyjustified.net/tlextras-2022.0r0.tar`。远端归档为 2,881,562,112 字节，引擎按需取文件。经代理完整下载压缩索引为 1,276,215 字节，耗时 2.50 秒。绕过本机显式代理后，分别对入口及 data1b 索引取前 1 KiB，各 3/3 成功。另一个 data1 主机的索引同样抽测三次，两次收到 HTTP 429。应沿用官方入口并允许重试。这些数据只反映一台机器，国内不同地区的下载速度和失败率仍需采样。

**依赖 biber 的模板。** 在本机使用真实引擎运行包含 `\usepackage[backend=biber]{biblatex}`、一条有效引用及 `\printbibliography` 的最小工程。引擎下载宏包后记录 `Running external tool biber` 和 `error: program not found`，退出码 1。M7.1 可在这里给出缺少 biber 的明确提示，并提供切换到已安装 biber 的本机 TeX 工具链的入口。

### 2026-11-22 Spike 实测

**可行路径。** 在 Windows x64 下载并启动官方 Tectonic 0.17.0。缓存为空的 Fandol 中文样例首编译成功，历时 248.54 秒，缓存 337 个文件、63,724,414 字节。启用 `--only-cached` 后，在另一输出目录离线重编同一份 GB/T 7714—2025 样例成功，历时 5.82 秒。编译覆盖中文、数学、表格、页内引用、中英文参考文献和 SyncTeX。BibTeX 与 GB/T 7714—2025 数字顺序制样式 v3.1.2 生成两页 PDF。PDF 已逐页渲染检查，公式、中文字体和文献表清晰可读；日志有数学字体大小替代警告，需要在更复杂公式和不同机器继续验证。[可复跑样例](../scripts/fixtures/tectonic-spike/gbt7714)、[GB/T 7714 样式 v3.1.2](https://github.com/zepinglee/gbt7714-bibtex-style/releases/tag/v3.1.2)

**SyncTeX。** 新增的 Node 探针解析真实 `.synctex.gz`，通过 PDF.js 取得文字坐标，并验证主文件和被包含文件的三组正向、反向及往返定位。三个点都落在指定页和源码行，坐标偏差小于 0.00001 PDF pt。过程也发现同一行的大包围框可能把反向跳转指到相邻命令行。探针现优先选用带源码映射的字形记录，重编夹具后通过。已有本机引擎和缓存时的完整 PowerShell 复跑命令如下：

```powershell
$env:TECTONIC_CACHE_DIR = (Resolve-Path artifacts/tectonic-spike/cache-gbt-cold)
New-Item -ItemType Directory -Force artifacts/tectonic-spike/synctex-build | Out-Null
artifacts/tectonic-spike/engine/tectonic.exe --only-cached --untrusted --synctex -o artifacts/tectonic-spike/synctex-build scripts/fixtures/tectonic-spike/synctex/main.tex
node scripts/tectonic-synctex-probe.mjs scripts/fixtures/tectonic-spike/synctex (Join-Path $PWD 'artifacts/tectonic-spike/synctex-build/main') main.tex 4 1 'WordHub first page probe.' parts/chapter.tex 2 2 'WordHub included source probe.' parts/chapter.tex 4 2 'WordHub second page probe.'
```

**USTCThesis 兼容性。** 官方 `ustcthesis` v5.1.1 原样模板在默认 v33 bundle 上未能完成编译。错误落在 `\maketitle` 调用的 `\str_case:Nn`，所加载的 LaTeX3 层为 2022-02-24。引擎退出码为 1，没有生成新 PDF。尚无证据表明当前默认 bundle 可编译这版模板。M7.1 应先用现代 TeX Live bundle 或 macOS/Windows 机器进一步验证；若无法提供匹配 bundle，第一版需要将 USTC 模板标为需要本机 TeX 引擎，并先支持通用 ctex 项目。USTC 原包为 2,211,880 字节，SHA-256 为 `0b6acb4b7ef4ba455cc1cb2fc7896e8f73946e813d88fc673ad0c9757fd622eb`。[模板 v5.1.1](https://github.com/ustctug/ustcthesis/tree/v5.1.1)

**平台包与下载。** 官方三平台压缩包都从 Release 下载并逐包校验了 API SHA-256。Windows 二进制为 51,538,432 字节且 Authenticode 未签名；macOS arm64 包含 ad-hoc 签名，macOS x64 没有代码签名段。macOS 的 Gatekeeper 与实机编译尚未验证。发布中没有独立签名文件，当前 Release 标为非 immutable，Git tag 未签名。官方 bundle 入口返回可分段读取的 2.88 GB 归档，其 1,276,215 字节索引在本机 2.50 秒下载完成。一次本机直连探测中，官方 relay 和 data1b 索引各 3/3 成功，另一数据主机 data1 有两次 HTTP 429。数据仅代表本机出口，不能推断国内各地区速度和失败率。产品应校验引擎 SHA-256、采用官方 bundle URL、对临时下载失败可重试，并继续在多个地区测量下载体验。[Tectonic 0.17.0 官方发布](https://github.com/tectonic-typesetting/tectonic/releases/tag/tectonic%400.17.0)

**范围判断。** 通用 ctex、BibTeX、当前 GB/T 7714—2025 样式和 SyncTeX 已具备进入 M7.1 基础工作台实现的本机证据。USTC 模板、macOS 执行、跨地区下载、字体覆盖与性能分位数仍待验收。首个样例改用通用 ctex 论文，先实现打开 `main.tex`、编译、PDF 预览和错误定位。TeX 子进程的文件系统隔离尚未在本次 CLI spike 中验证，工作台执行不可信项目之前还需落实并验证 Windows worker 仅访问项目与缓存目录。Tectonic 管理器对下载签名状态明确告警，biber 工程明确提示缺少外部工具。

### 2026-11-22 文件系统隔离实测（阻断项）

用真实 Tectonic 0.17.0 加 `--untrusted --only-cached`，经 [compiler.ts](../packages/runtime/src/latex/compiler.ts) 编译一个位于临时目录的项目：
- `input{<项目外绝对路径>}` **能读**：项目外文件的内容被排进了 PDF，日志里只有一行“accessing absolute path”警告。
- `immediateopenout` 写 `<项目外绝对路径>` **能写**：项目外出现了新文件。TeX Live 默认的 `openout_any=p` 会拒绝这种写入，Tectonic 不会。

**结论**：`--untrusted` 只关闭了 shell-escape 和外部工具，不限制读写路径。一个恶意 .tex（例如来路不明的模板）能读取用户的私密文件（如 SSH 密钥），并经由 PDF、日志或交给 Agent 的编译输出泄露出去；还能往任意位置写文件（如开机启动目录）。在实现以下其一之前，**不能编译不可信项目**：
1. 在操作系统层面限制 TeX 子进程的读写范围，只允许访问项目目录和缓存目录（Windows 用 AppContainer 或低完整性级别，macOS 用 sandbox-exec）；
2. 至少先做“信任此项目”确认（类似 VS Code 的工作区信任）：只有用户自建或明确信任的项目才能编译；导入的 zip 和模板默认不信任；
3. 交给 Agent 和模型的编译日志要过滤绝对路径读取的内容，并在出现 “accessing absolute path” 警告时提示用户。

M7.1 先做第 2 项和第 3 项；第 1 项顺延至 M7.6+，作为开放不可信外部 LaTeX 模板编译前的必做项。

## 第一个端到端验收样例

以**真实毕业论文**作为 M7.5 首个端到端验收样例（启动前先通知用户准备真实仓库与模板）：打开/挂载真实代码仓库 → 调研阅读源码与实验记录 → 纲领结合既有 `.docx` 模板做分层规划 → 多 Agent 协作撰写正文到 `manuscript/`（不改动任何代码文件）→ 评审质询证据、术语与逻辑一致性并返工 → 记录员抽取术语/论断与摘要 → 填充原 `.docx` 模板导出并在 Word/WPS 核验版式。LaTeX 通用 ctex 样例与专利草稿样例保留为后续扩展验收。
