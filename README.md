# 文枢（WordHub）

一个本地优先的多Agent写作桌面应用。纲领、写手、编辑、评审和史官围绕同一个项目协作，任务、工具调用、质询和用户裁决在群聊中可见；正文通过受控工具写入本地文件夹。

当前为`0.1.0-alpha`预发布阶段，最新版本见 [GitHub Releases](https://github.com/xqzh268/WordHub/releases)，优先支持Windows。小说的Markdown流程已可使用；学术写作已接入多Agent工作台、只读代码与实验目录、LaTeX编译预览和Word模板填充，真实毕业论文只[跑通了一章](docs/m7-5-acceptance.md)，整篇的端到端验收尚未完成。

## 当前能力与状态

| 阶段 | 当前状态 |
|---|---|
| M0–M2.1：桌面壳、存储、Agent工具与权限 | 已接入产品；历史验收与自动化记录见[文档索引](docs/README.md) |
| M3：工作流、质询、裁决与返工 | 裁决时序修复及确定性回归已落地；修复后的完整真实模型验收待重跑 |
| M4.1：纲领分层问答 | 表单卡、修改、跳过、重启续问、确认后写入五份设定文件已接入；产物为问答整理模板 |
| M4.2：固定顺序上下文 | 五层注入、人物筛选、500–800字完整句尾窗口、复杂章号大纲匹配和 faux 实际请求验证已接入；真实模型全流程重跑待补 |
| M4.3：确定性编辑检查 | 字数、AI腔词、对话占比、连续四字成语检查及事件提示已接入；当前提示不阻断工作流 |
| M4.4–M4.7 | 分类评审、事实表、定稿动作和空项目前三章真实回归已接入；M4.7历史回归为19/20，正在收尾性能与命名验证 |
| M6.2：关系图谱 | 人物、事件与伏笔连成一张可拖动的图，拖一个节点会带动相连的；可看“改动会牵动谁”、涉及哪些章；按章节播放（防剧透）。史官可以把整本书一次整理完，内容先标为待确认，可整章或全部确认。另有人物采访、多人物推演、认知边与别名；见[M6进展](docs/m6-progress.md) |
| M6.1b：书架形态 | 封面网格/列表、收藏、标签、集合、阅读状态与进度、元数据编辑、重复提示、高亮与批注；见[M6进展](docs/m6-progress.md) |
| M6.1：参考库底座 | 导入TXT/Markdown/EPUB/DOCX/有文字层的PDF，阅读、全文检索、选段提问、文风示范，Agent可用reference.*工具查阅；见[M6进展](docs/m6-progress.md)，路线见[M6计划](docs/m6-plan.md) |
| M5.1–M5.3：可编辑纸面、导出与自建Agent | Tiptap/ProseMirror Markdown子集编辑、哈希基线保存、冲突提示、revision撤销，以及DOCX/TXT导出已接入；Electron与真实模型验收见[M5进展](docs/m5-progress.md) |

当前可以链接中文路径的写作文件夹、创建会话、调用角色Agent、运行写手→编辑或评审流程、处理升级裁决，以及查看工具、用量和上下文来源。事件日志、运行快照和正文修订持久化到本地，支持已覆盖场景下的审批恢复和冲突保留。

界面有中文与英文，在「设置 → 外观 → 界面语言」切换，默认跟随系统，立即生效；只影响界面，不影响用什么语言写作。

详细实现范围和验收缺口见[M4进展](docs/m4-progress.md)，多服务商验收见[providers-acceptance](docs/providers-acceptance.md)。全量自动化通过不等于小说创作质量、跨章一致性或M4完整产品验收通过。

## 本地启动

建议使用Windows、Node.js24与npm；仓库声明的最低Node版本为22.19.0，CI使用24。依赖版本以`package-lock.json`为准。

在PowerShell中执行：

```powershell
git clone https://github.com/xqzh268/WordHub.git
cd WordHub
npm ci
npm run build:desktop
Remove-Item Env:ELECTRON_RUN_AS_NODE -ErrorAction SilentlyContinue
npm run dev:desktop
```

`build:desktop`生成存储、运行时和桌面构建；`dev:desktop`启动开发窗口。

Windows x64 用户可直接从 [GitHub Releases](https://github.com/xqzh268/WordHub/releases) 下载。日常写作推荐 NSIS 安装版，支持在应用内下载更新并重启安装。临时体验可选免安装 ZIP，能检查更新，升级时需要手动下载解压。详见[发行路线与更新说明](docs/release.md)。

### 模拟模式

无需密钥，可检查项目链接、任务、工具调用、审批和正文显示：

```powershell
$env:WORDHUB_MOCK = "1"
npm run dev:desktop
```

模拟模式通过Pi faux provider运行工具链，输出固定测试正文；它不验证真实模型的判断力或创作质量。退出后恢复真实模式：

```powershell
Remove-Item Env:WORDHUB_MOCK -ErrorAction SilentlyContinue
```

`WORDHUB_DEMO=1`用于载入设计预览数据，与真实项目验收分开。

### 真实模型

在设置页“服务商与密钥”为各服务商保存密钥并测试连接。预设取自Pi内置的服务商目录（OpenAI、Anthropic、OpenRouter、Moonshot、智谱等，模型清单随Pi更新），也可点“自定义…”填写Base URL、接口协议（OpenAI兼容Chat Completions / Responses / Anthropic Messages）与模型列表来接入任意兼容网关。密钥用Electron安全存储加密保存，也可通过各服务商的环境变量提供（如`DEEPSEEK_API_KEY`、`OPENAI_API_KEY`，自定义服务商为`<ID>_API_KEY`）；产品代码读取进程环境变量，不查询Windows用户/机器环境注册表。

默认写手为`deepseek-v4-pro/high`，评审为`deepseek-v4-pro/max`。设置页“模型分配”可为每个角色选择任一已添加服务商的模型和思考强度；已链接项目时按项目保存，否则保存为全局默认。移除服务商时，指向它的角色设置会一并清除。自定义服务商的模型可填写价格、上下文长度和是否支持思考；价格不填时先按模型ID在Pi目录里找同名模型作参考，找不到就标为“价格未知”，运行前预估会明确提示这部分费用未计入。自定义服务商可随时编辑，设置页还能一键把全部角色切到同一模型。真实运行会产生模型费用，聊天会展示运行前估算及实际用量。

在已链接小说项目的「设置 → 写作流程」中，可以用美元设置或关闭单次运行预算。默认无上限，修改从下一次新运行生效。同一次对话或写作工作流中的模型调用共享额度，审批恢复沿用该次运行的预算。启用后按配置单价保守预留整段模型上下文的输入费用，并用余额限制输出长度；因此估算低于上限也可能提前停止。已经写入的修订保留，调高或关闭上限后可重新发起。纲领草稿超出预算时仍可使用本地模板。此设置适用于支持输出限额的 OpenAI 兼容 Completions、Responses 和 Anthropic Messages；价格未知或接口不支持时会在调用前提示。图谱采访、推演及服务商连接测试独立计费。

## 延续同一会话

在同一会话中，可以先请 `@评审` 列出几种改法，再让 `@编辑` 按第二种改法继续。重开应用后，从左侧选择原会话即可查看历史。在回复下方展开“查看上下文”，可以看到这次沿用了几轮问答、哪些资料经过裁剪，以及各项文本的估算用量。

当前自动带入最近至多 6 轮普通问答。上一轮优先保留，过长时节选开头和结尾，并在“查看上下文”中注明；资料较多时实际轮数可能更少。新会话不会自动带入其他对话的问答，项目设定与已确认事实仍按角色共享。要让某条约定在所有会话生效，在自己的消息上点“记为项目决定”，或从会话摘要里升级，之后可在聊天顶部修改或撤回。更早的对话会整理成会话摘要：约定、决定和待办逐条登记，附作者原话，继续带给各角色，工作流里的要求也包括在内。摘要在聊天顶部查看，可以作废某条或重新整理，也可在项目设置里关闭。跨会话交接和记忆管理见 [M8 计划](docs/m8-plan.md)。

## 使用小说流程

1. 选择小说项目并链接一个本地写作文件夹，创建或选择会话。再次打开已有文件夹时，文枢沿用该项目的类型。
2. 输入“写一部唐代悬疑小说，主角是不良人”，进入纲领问答；补充主角、核心冲突和可选设定。
3. 检查回答并确认，系统才将五份问答整理文件写入`.wordhub/bible/`。当前仍需补充具体章节大纲和文风基准。
4. 输入“写第三章”，启动写手→编辑；输入“请评审第三章”，启动评审。包含“全流程”的章节请求会走写手→编辑→评审→返工模板。想控制篇幅，可以在指令里写“写第三章，三千字左右”，或把“每章五千字左右”记为项目决定。写手交稿不够时会按段补写，聊天里显示进度；补写会多花时间和模型费用。
5. 出现质询时查看线程与证据；两轮仍有分歧时，在裁决卡选择接受修改或保留原文。

`@写手`、`@编辑`、`@评审`等调用指定角色；`@all`启动全体咨询与纲领汇总。正文路径以项目内实际章节文件为准。

## 项目文件与存储

新项目支持选择小说或学术写作。学术项目提供多 Agent 工作台、受控文稿目录和可选的 LaTeX 模式，用法见[毕业论文工作流](docs/academic-ustcthesis-workflow.md)。项目类型记在 `.wordhub/project.json` 的 `kind` 字段中，取值为 `novel` 或 `academic`。旧版项目缺少此字段时按小说打开。以下为小说项目的目录示例。

```text
写作文件夹/
├─ chapters/                    # Markdown正文
└─ .wordhub/
   ├─ project.json              # 项目标识与项目类型
   └─ bible/
      ├─ outline.md             # 大纲
      ├─ characters.md          # 人物档案
      ├─ setting.md             # 设定词典
      ├─ style.md               # 文风基准
      └─ writing-plan.json      # 写作计划与问答
```

SQLite、事件、运行快照和正文版本保存在应用数据目录，Windows默认路径为`%APPDATA%\WordHub\projects\<projectId>`。它们与链接的写作文件夹分开保存；备份时需要同时保留两处数据。

写入范围由Agent权限和项目路径检查控制，拒绝目录穿越与符号链接访问。正文写入经过快照、哈希校验和原子替换；外部改动或并发冲突保留可追溯版本。正文编辑通过受控保存通道进入revision；导出（Word与文本，字体可选本机已安装字体）已接入；自建Agent表单（侧栏“新建 Agent”，保存在项目的 .wordhub/agents/）已接入。

## 验证

在仓库根目录执行：

```powershell
npm run validate:schema
npm run typecheck
npm run lint
npm test
npm run test:m2:faux
npm run test:m1:store
npm run build:desktop
npm run test:desktop
npm run test:layout
npm run test:m1:e2e
npm run test:providers:e2e
npm run test:paper:e2e
npm run test:export:e2e
npm run test:agent:e2e
npm run test:references:e2e
npm run test:graph:e2e
npm run test:i18n:e2e
```

2026-10-13重新验证的结果见[M4验证记录](docs/m4-progress.md#验证记录)。桌面相关脚本依赖已构建的`out/`。

### 真实回归

以下命令会调用真实模型并产生费用，统一使用“测试渠道”（默认模型`claude-haiku-5-5`，Anthropic Messages协议的自定义服务商），与产品默认的模型分配无关。渠道来源按以下顺序查找：

1. 环境变量`WORDHUB_TEST_BASE_URL`和`WORDHUB_TEST_API_KEY`；可选`WORDHUB_TEST_MODEL`，以及`WORDHUB_TEST_API`（`anthropic-messages`、`openai-completions`或`openai-responses`）。
2. 仓库根目录的`.wordhub-test.local.json`（已被Git忽略），按主机名从本机CC Switch读取地址与密钥：`{ "source": "cc-switch", "host": "relay.example.com", "model": "claude-haiku-5-5" }`。
3. `WORDHUB_TEST_CHANNEL=deepseek`，改用`DEEPSEEK_API_KEY`和`deepseek-flash`。

前面的来源已配置但不可用时，脚本会报错，不会改用后面的来源。渠道地址和密钥不要写进任何会提交的文件。渠道通常限制每分钟请求数，请逐个运行，不要并行。

```powershell
$env:WORDHUB_TEST_BASE_URL = "https://relay.example.com"
$env:WORDHUB_TEST_API_KEY = "<密钥>"
$env:WORDHUB_REQUIRE_LIVE = "1"
npm run test:m3:live
npm run test:m3:neutral
npm run test:providers:live
npm run test:paper:live
npm run test:agent:live
npm run test:references:live
npm run test:graph:live
Remove-Item Env:WORDHUB_REQUIRE_LIVE, Env:WORDHUB_TEST_API_KEY, Env:WORDHUB_TEST_BASE_URL -ErrorAction SilentlyContinue
```

`test:providers:live`在应用进程没有内置密钥的前提下，只用设置页添加的自定义服务商完成写章、定稿与强杀后审批恢复。`test:m3:live`检查质询、裁决、返工、章节文字和工作流终态；`test:m3:neutral`只给评审事实与评审意图，默认重复三次，度量检出率与误报率。没有测试渠道时默认跳过；设置`WORDHUB_REQUIRE_LIVE=1`后会明确失败。设置`WORDHUB_TEST_FULL_MODELS=1`可改用产品默认模型做对照，此时还需要`DEEPSEEK_API_KEY`。应用内保存的密钥不会自动提供给这些脚本。

[常规CI](.github/workflows/ci.yml)在Windows运行确定性门禁；[中立评测夜间任务](.github/workflows/m3-neutral-nightly.yml)配置为北京时间每日02:30，由GitHub Actions调度，使用仓库Secrets `WORDHUB_TEST_BASE_URL`与`WORDHUB_TEST_API_KEY`；两者都未配置时改用`DEEPSEEK_API_KEY`。[M3完整真实回归](.github/workflows/m3-live-manual.yml)保持手动触发。工作流文件已提供，远端运行结果须在Actions中另行确认。

## 仓库结构

| 目录 | 职责 |
|---|---|
| `apps/desktop/` | Electron主进程、preload、utilityProcess入口与React界面 |
| `packages/contracts/`、`schemas/` | 类型化IPC、领域类型与运行时契约 |
| `packages/store/` | SQLite、事件重放、版本、受控写盘与外部修改检测 |
| `packages/runtime/` | Agent、Pi执行、上下文、工具权限、任务协调、纲领问答与编辑检查 |
| `packages/novel/` | 小说角色配置与工作流模板 |
| `scripts/` | 桌面、恢复、faux与真实模型验证 |
| `examples/` | 契约样例与《长安夜》矛盾回归fixture |
| `docs/` | 计划、实现进展、历史验收、调研与ADR |

## 后续工作

M4收尾聚焦第三章写作耗时诊断、章节规范命名的真实模型验证，以及上下文构建的真实注入复核；本轮不做评审模型档位对照。首个真实题材沿用《长安夜》的唐代悬疑；当前样例只有少量回归文字，完整人物与情节设定需审阅确认后扩写。

参考库已支持书架阅读，关系图谱已支持按章查看、人物采访与推演。Windows x64 安装包（NSIS 自动更新）、ZIP 便携包及 GitHub Release 发版工作流已配置，详见[打包发版说明](docs/release.md)。下一阶段先用真实毕业论文跑通 [M7.5](docs/m7-plan.md)，再推进 [M8](docs/m8-plan.md) 的长对话与跨会话能力；文献管理增强安排在 M7.6 之后。

## 文档、贡献与许可

- [文档索引](docs/README.md)：从当前进展进入计划与历史验收。
- [领域词汇](CONTEXT.md)：项目、会话、运行、任务、事件、版本和正史。
- [贡献指南](CONTRIBUTING.md)：开发与提交门禁。
- [许可](LICENSE)：AGPL-3.0-only；贡献提交须遵循[CLA](CLA.md)。

