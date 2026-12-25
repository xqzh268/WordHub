import type { EnglishTable } from "./core";

/** 后台报错与说明行的英文，占位符按出现顺序写成 {0}{1}…。 */
export const EN_MESSAGES: EnglishTable = {
  本章: "This chapter",
  "{0} 到 {1} 字": "{0} to {1} words",
  "不少于 {0} 字": "at least {0} words",
  "{0} 字以内": "up to {0} words",
  "约 {0} 字": "about {0} words",
  "{0}现有 {1} 字，目标{2}，正在补写第 {3} 段，共 {4} 段":
    "{0} has {1} words, aiming for {2}. Expanding part {3} of {4}",
  "{0}共 {1} 字，超过约定的 {2}": "{0} has {1} words, over the target ({2})",
  "{0} 万": "{0} × 10K",
  已改用操作记录继续: "continuing from the action log",
  已把前面的查阅整理成要点继续:
    "continuing from a summary of the earlier reading",
  "上下文较长，{0}（约 {1} → {2} token）":
    "Long context: {0} (about {1} → {2} tokens)",
  人物状态: "Character status",
  新名词: "New term",
  关键事件: "Key event",
  人物关系: "Character relationship",
  各章: "The set of chapters",
  "第 {0} 章": "Chapter {0}",
  "内容超出版心 {0}pt": "content runs {0}pt past the text area",
  "{0}修正后没有重新检查编译：{1}":
    "{0} wasn't checked again after the fixes: {1}",
  原因不明: "unknown reason",
  "没有检查编译：{0}": "Compile check skipped: {0}",
  "其他文件：": "Other files:",
  "{0}没有发现问题，但其他文件有 {1} 处问题，需要你处理": [
    "{0} has no issues, but {1} issue in other files needs your attention",
    "{0} has no issues, but {1} issues in other files need your attention",
  ],
  "章节：{0}": "Chapter: {0}",
  "仍缺：{0}": "Still missing: {0}",
  "已登记：{0}": "Logged: {0}",
  "待登记（第 {0} 行）：{1}": "To be logged (line {0}): {1}",
  "已了结的质询：{0}": "Settled challenge: {0}",
  台账没有缺漏: "Nothing is missing from the evidence ledger",
  "台账已同步：新增 {0} 条": [
    "Evidence ledger updated: {0} entry added",
    "Evidence ledger updated: {0} entries added",
  ],
  "台账已按本章核对，没有新增条目":
    "Evidence ledger checked against this chapter; no new entries",
  "台账仍缺 {0} 个编号": [
    "Evidence ledger is still missing {0} ID",
    "Evidence ledger is still missing {0} IDs",
  ],
  台账只同步了一部分: "Evidence ledger was only partly updated",
  "台账没有同步，仍缺 {0} 个编号": [
    "Evidence ledger wasn't updated; {0} ID still missing",
    "Evidence ledger wasn't updated; {0} IDs still missing",
  ],
  台账没有同步: "Evidence ledger wasn't updated",
  "第 {0} 条": "Entry {0}",
  "学术配置文件路径含符号链接，已拒绝：{0}":
    "The path to the academic settings file contains a symbolic link, so it was blocked: {0}",
  "学术配置中的 mounts 必须是数组":
    "In the academic settings, “mounts” must be a list.",
  "第 {0} 个挂载项无效":
    "Read-only folder no. {0} in the academic settings is not valid.",
  "挂载标识无效：{0}": "This read-only folder ID is not valid: {0}",
  "挂载标识重复：{0}": "This read-only folder ID is used more than once: {0}",
  "挂载名称无效：{0}": "This read-only folder name is not valid: {0}",
  "挂载路径必须是绝对路径：{0}": "The read-only folder needs a full path: {0}",
  外部挂载目录只允许只读模式:
    "Folders outside the project can only be added as read-only.",
  模板路径必须是字符串: "The template path must be text.",
  模板路径包含非法字符:
    "The template path contains characters that aren't allowed.",
  学术配置文件格式无效: "The academic settings file is not in a valid format.",
  "不支持的学术写作场景：{0}":
    "This type of academic writing isn't supported: {0}",
  "学术配置中的 manuscriptDir 必须是字符串":
    "In the academic settings, “manuscriptDir” must be text.",
  "学术配置文件 academic.json 不是有效的 JSON":
    "The academic settings file, academic.json, is not valid JSON.",
  "空 XML 文档": "the XML document is empty",
  "XML 解析失败": "the XML couldn't be read",
  "{0} XML 无效：{1}": "{0} contains invalid XML: {1}",
  "Word 模板不存在或不是普通文件：{0}":
    "The Word template doesn't exist or isn't a regular file: {0}",
  "Word 模板体积超过 50 MB 上限": "The Word template is over the 50 MB limit.",
  "所选文件不是有效的 .docx 压缩包，无法解析":
    "The file you chose isn't a valid .docx file, so it can't be read.",
  "DOCX 条目过多（{0}），已拒绝":
    "This DOCX has too many files inside it ({0}), so it was blocked.",
  "DOCX 解压后体积过大，已拒绝":
    "This DOCX is too large once unpacked, so it was blocked.",
  "这不是有效的 .docx 模板（缺少 word/document.xml）":
    "This isn't a valid .docx template (word/document.xml is missing).",
  "Word 模板缺少 word/document.xml":
    "The Word template is missing word/document.xml.",
  "Word 模板缺少 <w:body> 节点":
    "The Word template is missing its <w:body> element.",
  "导出路径不能与原 Word 模板相同，请选择新的输出文件名":
    "You can't export over the original Word template. Choose a different file name.",
  导出当前文稿需要指定文件路径:
    "To export the current manuscript, specify its file path.",
  "项目的 {0}/ 里还没有文稿可导出":
    "There's no manuscript to export in the project's {0}/ folder yet.",
  "请写明学位论文的题目或核心研究主题。":
    "What is the title or main research topic of your thesis?",
  "这篇学位论文拟解决的核心科学或工程问题是什么？现有工作有哪些不足？":
    "What core scientific or engineering problem will this thesis solve? Where does existing work fall short?",
  "论文的核心研究方法、系统设计或创新点是什么？（建议列出 2–3 条）":
    "What are the thesis's main research methods, system design, or contributions? (2–3 points work well)",
  "请写明期刊/会议论文的题目或研究主题。":
    "What is the title or research topic of your journal or conference paper?",
  "本文针对的具体研究空白（Research Gap）或技术难题是什么？":
    "What specific research gap or technical problem does this paper address?",
  "本文最核心的算法/发现、对比基线与关键贡献是什么？":
    "What are the paper's main algorithm or finding, comparison baselines, and key contributions?",
  "请写明拟申请发明专利的发明名称或核心技术主题。":
    "What is the title or core technical subject of the invention you want to patent?",
  "现有技术存在哪些缺陷，本发明旨在解决什么具体技术问题？":
    "What are the shortcomings of the prior art, and what specific technical problem does this invention solve?",
  "本发明的技术方案关键步骤/模块组成与预期有益效果是什么？":
    "What key steps or modules make up the technical solution, and what benefits do you expect from it?",
  "请写明基金/项目申请书的申报题目或研究主题。":
    "What is the title or research topic of your grant or project proposal?",
  "拟凝练的关键科学问题（或关键技术瓶颈）与立项依据是什么？":
    "What key scientific questions (or technical bottlenecks) will the proposal address, and what is the rationale for the project?",
  "拟开展的主要研究内容、技术路线与前期研究基础分别有哪些？":
    "What are the main research tasks, the technical approach, and the preliminary work behind them?",
  "学术大纲、研究设定、术语与符号表和写作规范草稿已生成，请先查看上方草稿。确认后才会写入项目设定集（.wordhub/bible/）；也可以重新生成或修改回答。":
    "Drafts of the academic outline, research background, glossary of terms and symbols, and writing guidelines are ready. Review them above first. Nothing is written to the project's story bible (.wordhub/bible/) until you confirm. You can also regenerate the drafts or change your answers.",
  重新生成: "Regenerate",
  "当前已有哪几类可引用材料？（如代码仓路径、实验数据目录、参考文献；可跳过，系统也会自动扫描已挂载目录）":
    "What citable material do you already have? (For example, code repository paths, experiment data folders, or references. You can skip this; the read-only folders you've added are also scanned automatically.)",
  "希望采用怎样的章节体例或篇幅要求？（可跳过；若已绑定 Word 模板，将优先对齐模板骨架）":
    "What chapter structure or length do you need? (You can skip this. If a Word template is linked, its structure comes first.)",
  "有哪些必须统一的专有名词、英文缩写、数学符号或专利权利要求核心特征词？（可跳过）":
    "Which proper nouns, abbreviations, math symbols, or key patent claim terms must stay consistent? (You can skip this.)",
  "是否有特定格式与语体规范要求？（例如高校学位论文盲审规范、GB/T 7714 引用或专利审查语体；可跳过）":
    "Are there format or style rules to follow? (For example, your university's blind review rules, GB/T 7714 citations, or patent examination style. You can skip this.)",
  "有哪些尚未完成实验或尚待补充数据的边界条件需要强制标注占位标记？（可跳过）":
    "Which unfinished experiments, missing data, or boundary conditions must be marked with placeholders? (You can skip this.)",
  必答问题不能留空: "This question needs an answer.",
  "学术纲领输出缺少或过短的文档：{0}":
    "Planner's academic drafts are missing or too short: {0}",
  学术纲领草稿生成失败: "Couldn't generate the academic planning drafts.",
  模型请求失败: "The model request failed",
  学术纲领问答没有下一个问题: "There are no more academic planning questions.",
  "已启动学术分层纲领问答，请依次确认或补充研究要素。":
    "The academic planning questions have started. Confirm or fill in the research details one by one.",
  项目不存在: "This project doesn't exist.",
  学术纲领问答不存在: "These academic planning questions no longer exist.",
  未配置草稿模型: "No model is set for generating drafts.",
  问题ID无效: "The question ID is not valid.",
  未知学术纲领问题: "This academic planning question isn't recognized.",
  学术纲领问答尚未完成: "The academic planning questions aren't finished yet.",
  "草稿还在生成，请稍候再确认":
    "The drafts are still being generated. Wait a moment, then confirm.",
  挂载标识数量已达上限:
    "There are too many read-only folders with this name. Try a different name.",
  路径包含非法空字符:
    "The path contains a null character, which isn't allowed.",
  "工作区工具仅接受相对路径：{0}":
    "Workspace tools only accept relative paths: {0}",
  "不允许上级目录跳转（..）：{0}":
    "Paths can't go up to a parent folder (..): {0}",
  "路径前缀指定的根目录（{0}）与 root 参数（{1}）不一致":
    "The root folder in the path ({0}) doesn't match the root parameter ({1}).",
  "无效的工作区根目录标识：{0}":
    "This workspace root folder ID is not valid: {0}",
  "不允许访问受保护目录 .git：{0}":
    "The .git folder is protected and can't be opened: {0}",
  "不允许通过工作区工具访问 .wordhub 内部目录：{0}":
    "Workspace tools can't open WordHub's internal .wordhub folder: {0}",
  项目根目录不存在或不可访问:
    "The project folder doesn't exist or can't be opened.",
  当前项目: "Current project",
  "未找到外部挂载目录：{0}": "Couldn't find this read-only folder: {0}",
  "挂载目录不可用或不存在：{0}（{1}）":
    "This read-only folder doesn't exist or isn't available: {0} ({1})",
  "文件或目录不存在：{0}": "This file or folder doesn't exist: {0}",
  "路径包含指向根目录外部的符号链接，已拒绝：{0}":
    "The path contains a symbolic link that leads outside the root folder, so it was blocked: {0}",
  "路径越界到根目录之外，已拒绝：{0}":
    "The path leads outside the root folder, so it was blocked: {0}",
  "指定路径不是目录：{0}": "This path isn't a folder: {0}",
  搜索关键词不能为空: "Enter something to search for.",
  "请提供具体的文件相对路径，浏览目录请使用 workspace.tree":
    "Give the relative path of a specific file. To browse folders, use workspace.tree.",
  "目标不是普通文件（查看目录请用 workspace.tree）：{0}":
    "This isn't a regular file (to view a folder, use workspace.tree): {0}",
  "文件过大（{0} KB），超出单次只读上限（{1} KB）":
    "The file is too large ({0} KB). The limit for reading one file is {1} KB.",
  "二进制文件，暂不支持文本预览":
    "This is a binary file, so it can't be previewed as text.",
  "起始行 {0} 超出总行数（{1}）":
    "Start line {0} is past the end of the file ({1} lines)",
  "输出达到字符上限（{0}），请传 startLine={1} 续读":
    "Reached the limit of {0} characters; continue from line {1}",
  "单次最多返回 {0} 行，请传 startLine={1} 续读":
    "Up to {0} lines can be shown at a time; continue from line {1}",
  "出处「{0}」必须指向具体文件":
    "The source “{0}” must point to a specific file.",
  "出处「{0}」不是普通文件": "The source “{0}” isn't a regular file.",
  "出处「{0}」文件过大": "The source file “{0}” is too large.",
  "出处「{0}」是二进制文件，无法引用文本":
    "The source “{0}” is a binary file, so its text can't be cited.",
  "标识只能用小写英文字母、数字和连字符，以字母开头，至少 2 个字符":
    "The ID can only use lowercase letters, numbers, and hyphens. It must start with a letter and have at least 2 characters.",
  "标识 {0} 是内置 Agent，请换一个":
    "The ID {0} belongs to a built-in agent. Choose another one.",
  "显示名需要 1–12 个字": "The display name must be 1–12 characters.",
  "显示名不能含空白或 @（它同时是 @ 提及时用的名字）":
    "The display name can't contain spaces or @, because it's also the name used for @ mentions.",
  "标识 {0} 已被占用": "The ID {0} is already taken.",
  "显示名“{0}”已被其他 Agent 使用":
    "Another agent already uses the display name “{0}”.",
  "描述需要 1–200 个字，且为单行":
    "The description must be 1–200 characters on a single line.",
  系统提示词不能为空: "The system prompt can't be empty.",
  "系统提示词不能超过 8000 个字":
    "The system prompt can't be longer than 8,000 characters.",
  系统提示词含有不允许的控制字符:
    "The system prompt contains control characters, which aren't allowed.",
  "不支持的工具：{0}": "These tools aren't supported: {0}",
  至少选择一个工具: "Select at least one tool.",
  "不支持的写入范围：{0}": "These write scopes aren't supported: {0}",
  "写权限为“不写入”时不能勾选写入类工具":
    "This agent is set not to write, so writing tools can't be selected.",
  "写权限为“不写入”时不应设置写入范围":
    "This agent is set not to write, so it can't have a write scope.",
  "选择了写权限，需要勾选至少一个写入类工具":
    "This agent is allowed to write, so select at least one writing tool.",
  "选择了写权限，需要至少选择一个写入范围":
    "This agent is allowed to write, so select at least one write scope.",
  "“只提出修改”不能使用 doc.write（直接写入）；请改用 doc.propose，或把写权限设为“直接写入”":
    "“Suggest changes” can't use doc.write, which writes directly. Use doc.propose instead, or set the write permission to “Write directly”.",
  "使用 bible.propose 需要选择写入范围“设定集”":
    "To use bible.propose, include the story bible in the write scope.",
  "使用 doc.write / doc.propose 需要选择写入范围“文稿目录”":
    "To use doc.write or doc.propose, include the manuscript folder in the write scope.",
  "使用 doc.write / doc.propose 需要选择写入范围“章节”":
    "To use doc.write or doc.propose, include chapters in the write scope.",
  "不支持的读取范围：{0}": "These read scopes aren't supported: {0}",
  "使用参考库工具需要把读取范围选上“参考库”":
    "To use the Library tools, include the Library in the read scope.",
  "使用工作区代码与挂载目录工具需要把读取范围选上“工作区资料”":
    "To use the tools for workspace code and read-only folders, include “Workspace files” in the read scope.",
  "最大回合数需要是 1–30 的整数":
    "The maximum number of turns must be a whole number from 1 to 30.",
  "头像字最多 2 个字符，不含空白":
    "The avatar text can have up to 2 characters and no spaces.",
  "头像颜色需要是 #RRGGBB 格式": "The avatar color must be in #RRGGBB format.",
  "项目的 .wordhub/agents 路径含符号链接，已拒绝":
    "The project's .wordhub/agents path contains a symbolic link, so it was blocked.",
  "内置 Agent 不能在这里修改": "Built-in agents can't be changed here.",
  "找不到要修改的 Agent：{0}": "Couldn't find the agent to change: {0}",
  表单: "Form",
  "生成的 AGENT.md 无法被正确解析，未保存":
    "The generated AGENT.md couldn't be read back correctly, so it wasn't saved.",
  "找不到 Agent：{0}": "Couldn't find this agent: {0}",
  "内置 Agent 不能删除": "Built-in agents can't be deleted.",
  标识无效: "The ID is not valid.",
  "找不到项目 Agent：{0}": "Couldn't find this project agent: {0}",
  frontmatter必须是对象: "the frontmatter must be a set of fields",
  "缺少字段{0}": "the {0} field is missing",
  name格式无效: "the name field is not in a valid format",
  displayName不能为空: "displayName can't be empty",
  description不能为空: "description can't be empty",
  model必须是模型引用: "the model field must refer to a model",
  "model缺少provider/id/reasoning":
    "the model field is missing provider, id, or reasoning",
  tools必须是字符串数组: "tools must be a list of text values",
  "write必须是none、propose或write": "write must be none, propose, or write",
  memoryScopes必须包含read和write数组:
    "memoryScopes must include read and write lists",
  maxTurns必须在1到100之间: "maxTurns must be from 1 to 100",
  "缺少YAML frontmatter": "the YAML frontmatter is missing",
  frontmatter没有结束标记: "the frontmatter has no closing marker",
  "项目级 Agent 不能与内置 Agent 同名（{0}），已忽略；请改个标识":
    "a project agent can't have the same name as a built-in agent ({0}), so it was ignored; choose a different ID",
  "未声明writeScopes，禁止一切写入":
    "writeScopes isn't set, so all writing is blocked",
  "运行预算必须是大于 0 的有限金额（USD）":
    "The run budget must be an amount in USD greater than 0.",
  "无法读取这次运行的预算，请重新发起运行":
    "Couldn't read the budget for this run. Start the run again.",
  "运行预算已停止，无法发起下一次模型调用":
    "The run was stopped by its budget, so the model can't be called again.",
  "无法读取这次运行的费用账本，请重新发起运行":
    "Couldn't read the cost record for this run. Start the run again.",
  "运行预算不足，无法调用 {0}（上限 USD {1}，剩余 USD {2}，输入按上下文窗口预留 USD {3}）":
    "There isn't enough budget left to call {0} (limit USD {1}, remaining USD {2}, reserved for input based on the context window USD {3}).",
  "运行预算已启用，模型价格未知：{0}":
    "This run has a budget, but the price of this model is unknown: {0}",
  "运行预算不支持此模型的接口：{0} ({1})":
    "Run budgets don't support this model's API: {0} ({1})",
  "运行预算缺少可用的模型 Token 上限：{0}":
    "This run has a budget, but this model has no usable token limit: {0}",
  "运行预算缺少可用的模型价格：{0}":
    "This run has a budget, but this model has no usable price: {0}",
  "运行预算无法确认 {0} 已应用输出上限":
    "The run budget couldn't confirm that {0} applied the output limit.",
  "运行预算无法确认 {0} 遵守请求上限，已停止运行":
    "The run budget couldn't confirm that {0} kept to the request limit, so the run was stopped.",
  "运行预算限制了本次模型输出，任务未完成":
    "The run budget cut the model's output short, so the task isn't finished.",
  "模型达到输出上限，任务未完成":
    "The model reached its output limit, so the task isn't finished.",
  "运行预算无法确认模型请求已结束，已保留这次预留额度":
    "The run budget couldn't confirm that the model request ended, so the amount reserved for it is still held.",
  "只能读取 {0} 下的文稿文件": "Only manuscript files in {0} can be read.",
  章节不是普通文件: "This chapter isn't a regular file.",
  "章节文件过大，暂不支持显示": "This chapter file is too large to display.",
  "当前输入与附件约需 {0} token（当前指令约 {1}，附件约 {2}）":
    "Your message and attachments need about {0} tokens (message about {1}, attachments about {2})",
  "当前输入约需 {0} token": "Your message needs about {0} tokens",
  "请缩短当前指令、减少或拆分附件后重试。":
    "Shorten the message, or remove or split up attachments, then try again.",
  "请缩短当前指令后重试。": "Shorten the message, then try again.",
  "{0}，超过单次上下文可用预算（固定上限 {1} token）。{2}":
    "{0}, over the fixed limit of {1} tokens for a single request. {2}",
  会话不存在或不属于该项目:
    "This session doesn't exist or belongs to another project.",
  模型没有按要求的格式返回整理结果:
    "The model didn't return the summary in the required format.",
  "摘要里没有这一条：{0}": "This item isn't in the session summary: {0}",
  只能恢复由作者作废的条目:
    "Only items discarded by the author can be restored.",
  只能作废仍然有效的条目: "Only items that are still active can be discarded.",
  找不到这一轮对话: "Couldn't find this turn of the conversation.",
  已完成: "Completed",
  失败: "Failed",
  模型没有写出正文: "The model didn't write any text.",
  现稿没有正文: "The current draft has no text.",
  "模型没有写完这一段：{0}": "The model didn't finish this part: {0}",
  补写没有完成: "expansion didn't finish",
  已补写一遍: "already expanded once",
  补写后没有变长: "expanding didn't make it longer",
  扩写期间文稿被改动: "the manuscript was changed during expansion",
  "质询经过两轮仍未解决，请用户裁决。":
    "This challenge is still unresolved after two rounds and needs your ruling.",
  工作流不存在: "This workflow doesn't exist.",
  Agent运行: "Agent run",
  上游任务未成功完成: "An earlier task this one depends on didn't finish",
  没有可执行任务且没有待决裁决:
    "There are no tasks to run and no rulings waiting for you.",
  "没有写入文稿，请看它的说明后再发起":
    "Nothing was written to the manuscript; read the agent's explanation, then start again",
  任务没有完成: "The task didn't finish",
  "没有找到要检查的 LaTeX 章节": "no LaTeX chapters were found to check",
  "修正任务没有完成：{0}": "The fix didn't finish: {0}",
  项目里没有证据台账: "This project has no evidence ledger",
  "没有找到要处理的 LaTeX 章节": "No LaTeX chapters were found to process",
  "同步任务没有完成：{0}": "The update didn't finish: {0}",
  "内容较多，还有 {0} 项没有处理，可再次同步": [
    "There was a lot to process, and {0} item is left; you can sync again",
    "There was a lot to process, and {0} items are left; you can sync again",
  ],
  台账任务缺少范围记录:
    "The evidence ledger task has no record of what it should cover.",
  "工作流不存在：{0}": "This workflow doesn't exist: {0}",
  全体协作: "Everyone together",
  "非法任务终态：{0}": "This task ended in an unknown state: {0}",
  工作流定义必须包含id和nodes:
    "A workflow definition must include id and nodes.",
  "工作流节点重复：{0}": "This workflow step appears more than once: {0}",
  "工作流节点字段不完整：{0}": "This workflow step has missing fields: {0}",
  "工作流节点不能依赖自身：{0}": "A workflow step can't depend on itself: {0}",
  工作流包含不存在的依赖: "The workflow depends on a step that doesn't exist.",
  决定的内容不能为空: "The decision can't be empty.",
  "决定最多 {0} 字，现在有 {1} 字，请精简后再保存":
    "A decision can have up to {0} characters, and this one has {1}. Shorten it, then save again.",
  决定的类别无效: "The decision type is not valid.",
  "已经有同样的决定：{0}": "The same decision already exists: {0}",
  只能把摘要里仍然有效的约定或决定记为项目决定:
    "Only rules and decisions that are still active in the session summary can be saved as project decisions.",
  找不到这条作者消息: "Couldn't find this message from the author.",
  决定的状态无效: "The decision status is not valid.",
  "没有这条项目决定：{0}": "This project decision doesn't exist: {0}",
  "正文{0}字，少于最低要求{1}字。":
    "The manuscript has {0} words, below the minimum of {1}.",
  "正文{0}字，超过最高要求{1}字。":
    "The manuscript has {0} words, above the maximum of {1}.",
  "发现AI腔词：{0}。": "Phrases that sound AI-written: {0}.",
  "对话占比{0}%，超过{1}%上限。":
    "Dialogue makes up {0}% of the text, over the {1}% limit.",
  "连续四字成语超过{0}段：{1}。":
    "More than {0} four-character idioms in a row: {1}.",
  "{0}字体名无效：{1}": "Font name not valid ({0}): {1}",
  标题: "Heading",
  西文: "Latin text",
  "正文字号需在 6–72 磅之间": "The body font size must be from 6 to 72 points.",
  "行距需在 1–3 倍之间": "Line spacing must be from 1 to 3.",
  导出当前章需要指定章节:
    "To export the current chapter, specify which chapter.",
  "项目的 {0}/ 里还没有{1}可导出":
    "{1}: nothing to export in the project's {0}/ folder yet.",
  应用正在退出: "WordHub is closing.",
  "章节不存在或没有正文：{0}": "This chapter doesn't exist or has no text: {0}",
  所选章节不在时间轴上: "The selected chapter isn't on the timeline.",
  "到「{0}」为止，图谱里还没有已确认的人物「{1}」。":
    "As of “{0}”, the graph has no confirmed character named “{1}”.",
  "回答里提到了「{0}」，这个人物要到「{1}」才出现，超出了你选的「{2}」。":
    "The answer mentions “{0}”, who doesn't appear until “{1}”. That's later than “{2}”, the point you chose.",
  "回答标注了不存在的依据（{0}），这些说法没有出处。":
    "The answer cites sources that don't exist ({0}), so those claims have nothing behind them.",
  "回答没有标注任何依据，请谨慎采信。":
    "The answer doesn't cite any sources. Treat it with caution.",
  "还没有任何事实，无法记录":
    "There are no facts yet, so nothing can be recorded.",
  请选择要合并的两个人物: "Select the two characters to merge.",
  不能把一个人物合并到他自己: "A character can't be merged with itself.",
  "图谱里没有人物「{0}」": "The graph has no character named “{0}”.",
  "「{0}」已经设为「{1}」的别名，请先取消再重新设置":
    "“{0}” is already an alias of “{1}”. Remove that alias first, then set it again.",
  "「{0}」已经是「{1}」的别名，不能反过来合并":
    "“{0}” is already an alias of “{1}”, so they can't be merged the other way around.",
  这条别名不存在或已经取消: "This alias doesn't exist or was already removed.",
  "认知状态只能是“知道”或“不知道”":
    "What a character knows can only be set to “knows” or “doesn't know”.",
  只能为已确认的事实设置谁知道:
    "You can only set who knows a fact after it's confirmed.",
  没有可恢复的设置: "There's no setting to restore.",
  "模型返回了空回答，请重试": "The model returned an empty answer. Try again.",
  请先输入要问的问题: "Enter a question first.",
  "问题太长（最多 1000 字）":
    "The question is too long (up to 1,000 characters).",
  "对话太长，请新开一次采访":
    "This conversation is too long. Start a new interview.",
  还没有对话可以保存: "There's no conversation to save yet.",
  推演记录太长: "The simulation log is too long.",
  推演记录里有过长的条目: "The simulation log has an entry that's too long.",
  这个人物不在参与名单里: "This character isn't taking part in the simulation.",
  轮次超出范围: "The round number is out of range.",
  "模型没有给出这一轮的行动，请重试":
    "The model didn't give any actions for this round. Try again.",
  "提到了「{0}」，这个人物要到「{1}」才出现，超出了起点「{2}」。":
    "This mentions “{0}”, who doesn't appear until “{1}”. That's later than the starting point, “{2}”.",
  还没有推演记录: "There's no simulation log yet.",
  没有参与人物: "No characters are taking part.",
  还没有可保存的推演结果: "There are no simulation results to save yet.",
  参与的人物不能重复: "Each character can only take part once.",
  "推演需要 {0}–{1} 个人物参与": "A simulation needs {0}–{1} characters.",
  "轮数需要在 1–{0} 之间": "The number of rounds must be from 1 to {0}.",
  "“假如……”最多 {0} 字": "“What if…” can have up to {0} characters.",
  "模型的上下文窗口（{0}）装不下这次任务，请换用窗口更大的模型或缩小任务":
    "This task doesn't fit in the model's context window ({0}); switch to a model with a larger window or make the task smaller",
  "工具别名无效：{0}": "This tool alias is not valid: {0}",
  "工具别名冲突：{0} / {1}": "These tool aliases conflict: {0} / {1}",
  "已达到Agent的最大工具轮数，请缩小任务后重试":
    "The agent reached its maximum number of tool turns. Make the task smaller, then try again.",
  "{0}。服务商返回：{1}": "{0}. The provider said: {1}",
  连接中断: "The connection was lost",
  运行已取消: "The run was canceled",
  模型返回空响应且用量为零:
    "The model returned an empty response with no usage",
  运行快照缺少模型的工具调用消息:
    "The run snapshot is missing the model's tool call message.",
  "LaTeX 文件必须使用项目内相对路径":
    "The LaTeX file must use a relative path within the project.",
  "LaTeX 文件必须位于项目目录内":
    "The LaTeX file must be inside the project folder.",
  "LaTeX 主文件必须是普通文件": "The LaTeX main file must be a regular file.",
  编译输出目录不能是符号链接:
    "The compile output folder can't be a symbolic link.",
  编译输出目录必须位于项目目录内:
    "The compile output folder must be inside the project folder.",
  "正在下载依赖 · {0} 项": [
    "Downloading dependencies · {0} item",
    "Downloading dependencies · {0} items",
  ],
  "排版 · 第 {0} 轮": "Typesetting · Pass {0}",
  正在处理参考文献: "Processing references",
  "正在生成 PDF": "Creating PDF",
  "当前平台（{0}）暂不支持内置 LaTeX 引擎，仅支持 Windows x64、macOS arm64 与 macOS x64":
    "The built-in LaTeX engine isn't available for this platform ({0}). It only supports Windows x64, macOS arm64, and macOS x64.",
  "已取消 LaTeX 引擎安装": "LaTeX engine installation canceled.",
  "网络请求失败：{0}": "The network request failed: {0}",
  "服务器暂时不可用（HTTP {0}）":
    "The server is temporarily unavailable (HTTP {0})",
  "下载 LaTeX 引擎失败（HTTP {0}）":
    "Couldn't download the LaTeX engine (HTTP {0}).",
  "下载中断：{0}": "The download was interrupted: {0}",
  "LaTeX 引擎下载大小不符：期望 {0} 字节，实际 {1} 字节":
    "The LaTeX engine download is the wrong size: expected {0} bytes, got {1} bytes",
  "LaTeX 引擎校验失败（SHA-256 不一致）：期望 {0}，实际 {1}":
    "The LaTeX engine download failed its integrity check (SHA-256 mismatch): expected {0}, got {1}",
  "发布包中找不到 {0}": "Couldn't find {0} in the downloaded package.",
  "{0}；已重试 {1} 次，请检查网络后重试": [
    "{0}; tried again once. Check your network, then try again.",
    "{0}; tried again {1} times. Check your network, then try again.",
  ],
  "LaTeX 文件路径无效": "The LaTeX file path is not valid.",
  "LaTeX 文件路径必须是项目内相对路径":
    "The LaTeX file path must be relative and within the project.",
  "不允许通过符号链接读取 LaTeX 配置":
    "LaTeX settings can't be read through a symbolic link.",
  "LaTeX 主文件配置格式无效":
    "The LaTeX main file setting is not in a valid format.",
  "只能读取 LaTeX 源码文件": "Only LaTeX source files can be read.",
  "LaTeX 文件不是普通文件": "This LaTeX file isn't a regular file.",
  "LaTeX 文件过大，暂不支持显示": "This LaTeX file is too large to display.",
  "只能保存 LaTeX 源码文件": "Only LaTeX source files can be saved.",
  不允许修改项目依赖目录:
    "Files in the project's dependency folders can't be changed.",
  "LaTeX 文件内容无效": "The content of the LaTeX file is not valid.",
  "LaTeX 文件过大，暂不支持保存": "This LaTeX file is too large to save.",
  "保存 LaTeX 文件需要有效的基线哈希":
    "The LaTeX file can't be saved without a valid base hash. Reload the file, then try again.",
  "仅支持保存 UTF-8 编码的 LaTeX 文件":
    "Only LaTeX files encoded in UTF-8 can be saved.",
  "LaTeX 主文件必须是项目内的 .tex 文件":
    "The LaTeX main file must be a .tex file in the project.",
  "LaTeX 主文件不是普通文件": "The LaTeX main file isn't a regular file.",
  "不允许通过符号链接写入 LaTeX 配置":
    "LaTeX settings can't be written through a symbolic link.",
  "LaTeX 配置目录无效": "The LaTeX settings folder is not valid.",
  "PDF 文件无效": "The PDF file is not valid.",
  "PDF 大小无效": "The size of the PDF is not valid.",
  "此项目的 PDF 预览不可用，请重新编译。":
    "The PDF preview for this project isn't available. Compile again.",
  "（无法解析的绝对路径）": "(absolute path that couldn't be read)",
  "LaTeX 引擎正在安装，请等待完成或先取消":
    "The LaTeX engine is being installed. Wait for it to finish, or cancel it first.",
  "有编译正在进行，请稍后再清理缓存":
    "A compile is in progress. Clear the cache after it finishes.",
  "SyncTeX 源码路径无效": "The SyncTeX source path is not valid.",
  "SyncTeX 源码行号无效": "The SyncTeX source line number is not valid.",
  "SyncTeX PDF 页码无效": "The SyncTeX PDF page number is not valid.",
  "SyncTeX PDF 坐标无效": "The SyncTeX PDF coordinates are not valid.",
  "此项目尚未被信任。LaTeX 编译可读写项目外的文件，请确认来源可靠后再信任。":
    "You haven't trusted this project yet. Compiling LaTeX can read and write files outside the project, so make sure you know where it came from before you trust it.",
  "LaTeX 引擎已损坏，请在设置中重新安装。":
    "The LaTeX engine is damaged. Reinstall it in Settings.",
  "尚未安装 LaTeX 引擎，请在设置中安装。":
    "Install the LaTeX engine in Settings.",
  检查已取消: "the check was canceled",
  "此项目尚未被信任。": "You haven't trusted this project yet.",
  已被新的编译请求取代: "Replaced by a newer compile request",
  准备检查: "Preparing the check",
  预览已停止: "Preview stopped",
  "预览资源超过 512 MB，请使用完整编译":
    "The preview files are over 512 MB. Use a full compile instead.",
  "草稿文件不在当前项目，请刷新文件列表":
    "A draft file isn't in the current project. Refresh the file list.",
  启动排版引擎: "Starting the typesetting engine",
  "预览 PDF 超过 32 MB": "The preview PDF is over 32 MB.",
  项目尚未被信任: "this project isn't trusted yet",
  "LaTeX 引擎已损坏，请在设置中重新安装":
    "the LaTeX engine is damaged; reinstall it in Settings",
  "尚未安装 LaTeX 引擎": "the LaTeX engine isn't installed yet",
  被你的操作中断: "interrupted by something you did",
  编译超时: "compiling timed out",
  "缺少宏包缓存，请先联网编译一次":
    "some packages aren't cached; compile once while online first",
  "缺少外部工具 {0}": "the external tool {0} is missing",
  "宏包下载失败，请检查网络后重试":
    "couldn't download packages; check your network, then try again",
  "编译失败，引擎没有给出错误说明":
    "compiling failed, and the engine didn't say why",
  "编译没有完成：{0}": "compiling didn't finish: {0}",
  "SyncTeX 文件过大": "The SyncTeX file is too large.",
  "SyncTeX 压缩数据无效": "The compressed SyncTeX data is not valid.",
  "SyncTeX 文件无效": "The SyncTeX file is not valid.",
  "SyncTeX {0} 无效": "The SyncTeX {0} is not valid.",
  "SyncTeX 解压内容过大": "The SyncTeX data is too large once unpacked.",
  "SyncTeX 内容头无效": "The SyncTeX header is not valid.",
  "不支持的 SyncTeX 版本": "This SyncTeX version isn't supported.",
  "SyncTeX 输出格式不是 PDF": "The SyncTeX output format isn't PDF.",
  "SyncTeX 缺少结束标记": "The SyncTeX file has no end marker.",
  单位: "unit",
  放大倍率: "magnification",
  "X 偏移": "X offset",
  "Y 偏移": "Y offset",
  "SyncTeX 单位或放大倍率无效":
    "The SyncTeX unit or magnification is not valid.",
  "SyncTeX 定位记录过多": "The SyncTeX file has too many position records.",
  "SyncTeX 中没有当前项目定位记录":
    "The SyncTeX file has no position records for this project.",
  "SyncTeX 文件必须位于项目目录内":
    "The SyncTeX file must be inside the project folder.",
  "LaTeX 主文件必须位于项目目录内":
    "The LaTeX main file must be inside the project folder.",
  "LaTeX 主文件必须是 .tex 文件": "The LaTeX main file must be a .tex file.",
  "SyncTeX 输出目录不能是符号链接":
    "The SyncTeX output folder can't be a symbolic link.",
  "SyncTeX 输出目录必须位于项目目录内":
    "The SyncTeX output folder must be inside the project folder.",
  "SyncTeX 文件不存在": "The SyncTeX file doesn't exist.",
  请求超时: "The request timed out",
  "无法连接服务商：{0}": "Couldn't connect to the provider: {0}",
  服务商拒绝了密钥或没有权限:
    "The provider rejected the API key, or the key doesn't have access",
  余额不足: "The balance is too low",
  请求过于频繁或额度用尽: "Too many requests, or the quota is used up",
  服务商内部错误: "The provider had an internal error",
  请求被拒绝: "The request was rejected",
  接口返回的内容不符合该协议: "The API's response doesn't match this protocol",
  请先填写用于探测的模型ID: "Enter a model ID to test with first.",
  服务商提示该密钥已失效: "The provider says this API key is no longer valid",
  尚未配置API密钥: "No API key is set up yet",
  查询余额超时: "Checking the balance timed out",
  "没有这个预设：{0}": "This preset doesn't exist: {0}",
  "{0}必须是不小于0的数字": "{0} must be a number that's 0 or higher.",
  模型ID不能为空: "The model ID can't be empty.",
  "模型ID重复：{0}": "This model ID is used more than once: {0}",
  "{0}的思考档位无效": "The reasoning effort levels for {0} are not valid.",
  "{0}的输入价格": "The input price for {0}",
  "{0}的输出价格": "The output price for {0}",
  "{0}的缓存价格": "The cache price for {0}",
  "{0}的最大输出必须是正整数":
    "The maximum output for {0} must be a whole number greater than 0.",
  "{0}的上下文长度必须是正整数":
    "The context length for {0} must be a whole number greater than 0.",
  "{0}的上下文来源无效": "The context source for {0} is not valid.",
  "Base URL必须是有效的http(s)地址":
    "The base URL must be a valid http(s) address.",
  "Provider ID需以小写字母开头，只含小写字母、数字和连字符":
    "The provider ID must start with a lowercase letter and use only lowercase letters, numbers, and hyphens.",
  "ID {0} 与内置Provider重名，请换一个":
    "The ID {0} belongs to a built-in provider. Choose another one.",
  不支持的接口协议: "This API protocol isn't supported.",
  至少需要添加一个模型: "Add at least one model.",
  "自定义Provider {0} 缺少api或baseUrl":
    "The custom provider {0} is missing api or baseUrl.",
  接口返回的不是模型列表: "The API's response isn't a model list.",
  "请求模型列表超时，请检查Base URL和网络":
    "The model list request timed out. Check the base URL and your network.",
  "服务商拒绝了请求（HTTP {0}），请检查API密钥":
    "The provider rejected the request (HTTP {0}). Check the API key.",
  "获取模型列表失败（HTTP {0}）": "Couldn't get the model list (HTTP {0}).",
  "接口返回的不是JSON，请检查Base URL是否指向API地址":
    "The API didn't return JSON. Check that the base URL points to the API address.",
  "接口不存在（HTTP 404）：{0}。该服务商可能不提供模型列表，请手动填写模型ID":
    "The API address doesn't exist (HTTP 404): {0}. This provider may not offer a model list, so enter the model ID yourself.",
  整理请求超时: "The summary request timed out",
  "{0}必须是对象": "{0} must be a JSON object.",
  "{0}格式无效：需要schemaVersion、defaults和providers":
    "{0} is not in a valid format: it needs schemaVersion, defaults, and providers.",
  "{0}.defaults不是有效模型引用":
    "{0}.defaults doesn't refer to a valid model.",
  "{0}.providers包含无效项":
    "{0}.providers contains an item that is not valid.",
  "{0}.providers包含无效Provider":
    "{0}.providers contains a provider that is not valid.",
  "模型不存在或未启用：{0}/{1}":
    "This model doesn't exist or isn't turned on: {0}/{1}",
  "模型不支持思考强度：{0}": "This model doesn't support reasoning effort: {0}",
  "模型不支持思考强度{0}：{1}":
    "Reasoning effort {0} isn't supported by this model: {1}",
  "模型不存在：{0}/{1}": "This model doesn't exist: {0}/{1}",
  "Pi未提供内置模型{0}": "The built-in model {0} isn't available from Pi.",
  "Provider ID已存在：{0}": "This provider ID already exists: {0}",
  "{0}是预设服务商，不能用自定义配置覆盖":
    "{0} is a preset provider, so a custom setup can't replace it.",
  "没有这个服务商：{0}": "This provider doesn't exist: {0}",
  自定义服务商请通过编辑配置修改接口地址:
    "To change the base URL of a custom provider, edit its settings.",
  自定义服务商请通过编辑配置修改模型列表:
    "To change the model list of a custom provider, edit its settings.",
  "{0}正在使用要删除的模型，请先在“模型分配”里改用其他模型后再删除":
    "A model you're deleting is in use by {0}. Switch to another model under “Agent models” first, then delete this one.",
  至少需要保留一个可见模型: "Keep at least one model visible.",
  默认服务商不能删除: "The default provider can't be deleted.",
  "{0}正在使用该服务商的模型，请先在“模型分配”里改用其他模型再停用":
    "This provider's models are in use by {0}. Switch to other models under “Agent models” first, then turn the provider off.",
  "上下文长度必须是1到{0}之间的整数":
    "The context length must be a whole number from 1 to {0}.",
  上下文来源无效: "The context source is not valid.",
  "服务商{0}没有这个模型：{1}": "The provider {0} doesn't have this model: {1}",
  "Agent不存在或配置无效：{0}；{1}":
    "This agent doesn't exist or its settings are not valid: {0}; {1}",
  Agent不存在: "This agent doesn't exist.",
  "模型输出缺少或过短的文档：{0}":
    "The model's drafts are missing or too short: {0}",
  纲领草稿生成失败: "Couldn't generate the planning drafts.",
  "用一句话说说这本书想写什么。":
    "In one sentence, what do you want this book to be about?",
  "主角是谁？他/她最想得到什么？":
    "Who is the main character? What do they want most?",
  "主角要面对的核心冲突是什么？":
    "What is the central conflict the main character faces?",
  "故事发生在怎样的世界或时代？（可跳过）":
    "What kind of world or era is the story set in? (You can skip this.)",
  "希望采用什么视角和叙事基调？（可跳过）":
    "What point of view and narrative tone would you like? (You can skip this.)",
  "你希望读者读完后留下什么主题感受？（可跳过）":
    "What theme or feeling should stay with readers after they finish? (You can skip this.)",
  "目标读者是谁？（可跳过）":
    "Who are your target readers? (You can skip this.)",
  "预计写多少章？（可跳过）":
    "About how many chapters do you plan to write? (You can skip this.)",
  "有哪些必须出现的元素？（可跳过）":
    "What elements must appear? (You can skip this.)",
  "有哪些不希望出现的内容？（可跳过）":
    "What would you like to keep out of the story? (You can skip this.)",
  "大纲、人物档案、设定词典和文风基准的草稿已经生成，请先看上方的草稿。确认后才会写入项目设定集；也可以重新生成。":
    "Drafts of the outline, character profiles, setting guide, and style guide are ready. Review them above first. Nothing is written to the project's story bible until you confirm. You can also regenerate the drafts.",
  "未知纲领问题：{0}": "This planning question isn't recognized: {0}",
  纲领问答没有下一个问题: "There are no more planning questions.",
  "已提取首句，请完成纲领问答。":
    "Your opening message has been read. Now answer the planning questions.",
  纲领问答不存在: "These planning questions no longer exist.",
  未知纲领问题: "This planning question isn't recognized.",
  纲领问答尚未完成: "The planning questions aren't finished yet.",
  单次运行预算必须是大于零的有限美元金额:
    "The budget per run must be an amount in US dollars greater than zero.",
  "无法读取预算，请检查 .wordhub/preferences.json 是否为有效 JSON":
    "Couldn't read the budget. Check that .wordhub/preferences.json is valid JSON.",
  "项目偏好文件 .wordhub/preferences.json 格式无效":
    "The project preferences file, .wordhub/preferences.json, is not in a valid format.",
  项目ID无效: "The project ID is not valid.",
  "项目列表已变化，请重新展开": "The project list has changed. Open it again.",
  项目名称或类型无效: "The project name or type is not valid.",
  "项目标识已变化，请检查文件夹":
    "The project ID has changed. Check the project folder.",
  "项目未登记，请刷新列表": "This project isn't on the list. Refresh the list.",
  "项目目录不可用或项目标识已变化，请检查原目录":
    "The project folder isn't available, or its project ID has changed. Check the original folder.",
  项目或会话数据不可用: "The project or session data isn't available.",
  无效的项目类型: "This project type is not valid.",
  项目文件中包含不支持的项目类型:
    "The project file contains a project type that isn't supported.",
  "项目描述符指向另一文件夹，不能复用":
    "This folder's project file points to a different folder, so it can't be reused.",
  "项目的 .wordhub/references 路径含符号链接，已拒绝":
    "The project's .wordhub/references path contains a symbolic link, so it was blocked.",
  "参考资料标识无效：{0}": "This reference ID is not valid: {0}",
  "章节标识无效：{0}": "This chapter ID is not valid: {0}",
  "找不到文件：{0}": "Couldn't find this file: {0}",
  "文件过大（{0} MB），上限 {1} MB":
    "The file is too large ({0} MB). The limit is {1} MB.",
  "没有解析出任何正文，无法导入":
    "No text was found in this file, so it can't be imported.",
  "章节数过多（{0}），上限 {1}":
    "There are too many chapters ({0}). The limit is {1}.",
  "正文过长（{0} 字），上限 {1} 字":
    "The text is too long ({0} characters). The limit is {1} characters.",
  "参考库里没有这份资料：{0}": "This reference isn't in the Library: {0}",
  "《{0}》没有章节 {1}": "“{0}” has no chapter {1}.",
  检索词不能为空: "Enter something to search for.",
  "检索词过长（上限 100 字）":
    "The search text is too long (up to 100 characters).",
  选段范围无效: "The selected passage is not valid.",
  "这不是有效的 DOCX（缺少 word/document.xml）":
    "This isn't a valid DOCX file (word/document.xml is missing).",
  "DOCX 里没有可读取的文字": "This DOCX file has no readable text.",
  "这本 EPUB 带有 DRM 加密保护，文枢不提供去除 DRM 的功能，无法导入。请使用你有权使用的无 DRM 版本。":
    "This EPUB is protected by DRM. WordHub can't remove DRM, so the book can't be imported. Use a DRM-free version you have the right to use.",
  "EPUB 缺少 META-INF/container.xml，不是有效的电子书":
    "This EPUB is missing META-INF/container.xml, so it isn't a valid ebook.",
  "EPUB 找不到包文件（OPF）":
    "Couldn't find the package file (OPF) in this EPUB.",
  "EPUB 里没有可读取的正文": "This EPUB has no readable text.",
  "（无扩展名）": "(no file extension)",
  "{0} 的内容不是 {1} 文件（文件头不对），请确认文件没有损坏或改错了扩展名":
    "{0} isn't really a {1} file (its file header is wrong). Check that it isn't damaged and has the right extension.",
  "{0} 的内容不是 PDF 文件（文件头不对）":
    "{0} isn't really a PDF file (its file header is wrong).",
  "这个 PDF 设置了密码，无法导入":
    "This PDF is password-protected, so it can't be imported.",
  "PDF 文件已损坏或格式不受支持，无法读取（{0}）":
    "This PDF is damaged or its format isn't supported, so it can't be read ({0}).",
  "这个 PDF 有 {0} 页，超过上限 {1} 页":
    "This PDF has {0} pages, over the limit of {1}.",
  "这个 PDF 没有可提取的文字层（可能是扫描件）。文枢暂不支持 OCR，请先用其他工具转成带文字层的 PDF，或改用 EPUB/TXT。":
    "This PDF has no text layer to read; it may be a scan. WordHub doesn't support OCR yet. Use another tool to add a text layer first, or import an EPUB or TXT file instead.",
  "{0}文件已损坏或不是有效的压缩包，无法读取":
    "This {0} file is damaged or isn't a valid archive, so it can't be read.",
  "{0}文件内的条目过多（{1}），已拒绝":
    "This {0} file has too many files inside it ({1}), so it was blocked.",
  "{0}文件解压后过大，已拒绝":
    "This {0} file is too large once unpacked, so it was blocked.",
  "标签太长（上限 30 字）：{0}…":
    "This tag is too long (up to 30 characters): {0}…",
  "标签里不能有逗号、分号或控制字符：{0}":
    "Tags can't contain commas, semicolons, or control characters: {0}",
  "每本书最多 20 个标签": "Each book can have up to 20 tags.",
  "{0}太长（上限 {1} 字）":
    "{0}: this text is too long (up to {1} characters).",
  "{0}含有不允许的控制字符":
    "{0}: this text contains control characters, which aren't allowed.",
  "书名需要 1–200 个字": "The title must be 1–200 characters.",
  书名含有不允许的控制字符:
    "The title contains control characters, which aren't allowed.",
  "DOI 格式应为 10.xxxx/xxxx": "A DOI should look like 10.xxxx/xxxx.",
  "ISBN 应为 10 或 13 位数字（可含连字符，末位可为 X）":
    "An ISBN should have 10 or 13 digits. It can include hyphens, and the last character can be X.",
  "不支持的资料类型：{0}": "This reference type isn't supported: {0}",
  "年份需要是 1000–2200 之间的整数":
    "The year must be a whole number from 1000 to 2200.",
  "不支持的阅读状态：{0}": "This reading status isn't supported: {0}",
  "集合不存在：{0}": "These collections don't exist: {0}",
  "集合名需要 1–40 个字": "The collection name must be 1–40 characters.",
  集合名含有不允许的控制字符:
    "The collection name contains control characters, which aren't allowed.",
  "已经有叫“{0}”的集合": "There's already a collection named “{0}”.",
  "集合最多 100 个": "You can have up to 100 collections.",
  集合不存在: "This collection doesn't exist.",
  "批注太长（上限 2000 字）": "The note is too long (up to 2,000 characters).",
  批注含有不允许的控制字符:
    "The note contains control characters, which aren't allowed.",
  "不支持的高亮颜色：{0}": "This highlight color isn't supported: {0}",
  "一次高亮最多 5000 字": "You can highlight up to 5,000 characters at a time.",
  "每本书最多 2000 条批注": "Each book can have up to 2,000 notes.",
  这条批注不存在: "This note doesn't exist.",
  "选段太短（{0} 字），至少 {1} 字才看得出文风":
    "The passage is too short ({0} characters). It takes at least {1} characters to show a style.",
  "选段太长（{0} 字），每段示范不超过 {1} 字":
    "The passage is too long ({0} characters). Each style sample can have up to {1} characters.",
  "文风示范最多保留 {0} 段，请先删掉不用的再添加":
    "You can keep up to {0} style samples. Delete one you don't use, then add this one.",
  这段文字已经在文风示范里了: "This passage is already in your style samples.",
  没有这一段示范: "This style sample doesn't exist.",
  "{0}无效": "{0} is not valid.",
  "只能编辑 {0} 下的 Markdown 章节：{1}":
    "Only Markdown chapters in {0} can be edited: {1}",
  存储目录不能在运行中切换:
    "The storage folder can't be changed while WordHub is running.",
  重命名会话需要项目ID: "Renaming a session requires a project ID.",
  项目ID: "Project ID",
  会话ID: "Session ID",
  条目编号: "Item ID",
  条目状态必须是布尔值: "The item status must be true or false.",
  运行ID: "Run ID",
  决定编号: "Decision ID",
  还没有文风示范: "There are no style samples yet.",
  项目偏好的开关必须是布尔值:
    "Project preference switches must be true or false.",
  事实编号: "Fact ID",
  决定只能是确认或驳回: "A fact can only be confirmed or dismissed.",
  事实不存在: "This fact doesn't exist.",
  需要选择预设或填写自定义Provider:
    "Choose a preset or enter a custom provider.",
  只有学术项目可以修改学术配置:
    "Only academic projects can change academic settings.",
  只有学术项目可以挂载只读目录:
    "Only academic projects can add read-only folders.",
  只能挂载已存在的文件夹:
    "Only an existing folder can be added as a read-only folder.",
  "该项目目录已直接打开，无需重复挂载":
    "This folder is already open as the project, so there's no need to add it again.",
  只有学术项目可以管理挂载目录:
    "Only academic projects can manage read-only folders.",
  只有学术项目支持工作区浏览:
    "Only academic projects can browse the workspace.",
  只有学术项目支持工作区检索:
    "Only academic projects can search the workspace.",
  只有学术项目支持只读查看工作区文件:
    "Only academic projects can view workspace files.",
  "只有学术项目可以配置 Word 模板":
    "Only academic projects can set a Word template.",
  "只有学术项目可以清除 Word 模板":
    "Only academic projects can remove a Word template.",
  "只有学术项目支持解析 Word 模板":
    "Only academic projects can read a Word template.",
  "尚未绑定 Word（.docx）模板，请先在工作区面板选择模板":
    "No Word template (.docx) is set yet. Choose one under “Workspace and folders” first.",
  "{0}的API密钥未配置，请在设置页添加":
    "No API key is set up for {0}. Add one in Settings.",
  没有可继续的中断运行: "There's no interrupted run to continue.",
  "服务商不可用：{0}": "This provider isn't available: {0}",
  "该服务商已停用，请先启用后再测试连接":
    "This provider is turned off. Turn it on, then test the connection.",
  "服务商或模型不可用：{0}": "This provider or model isn't available: {0}",
  "连接成功（{0}，{1} ms）。": "Connected ({0}, {1} ms).",
  "该审批没有可恢复的运行快照，请重新发起":
    "This approval has no run snapshot to resume from. Start the run again.",
  "{0}的API密钥未配置，无法恢复这次审批":
    "No API key is set up for {0}, so this approval can't be resumed.",
  该运行没有可恢复的审批: "This run has no approval to resume.",
  "请先填写 Base URL": "Enter a base URL first.",
  "工具未获授权：{0}": "This tool isn't allowed: {0}",
  用户拒绝: "Rejected by the user",
  "运行快照不存在，请重新发起":
    "The run snapshot doesn't exist. Start the run again.",
  质询等待用户裁决: "A challenge is waiting for your ruling",
  配置验证失败: "The settings didn't pass validation",
  "权限拒绝：{0}：{1}": "Permission denied for {0}: {1}",
  Agent未声明此工具: "this agent isn't set up to use this tool",
  Agent没有参考库的读取范围:
    "this agent's read scope doesn't include the Library",
  "Agent没有工作区代码/资料的读取范围":
    "this agent's read scope doesn't include workspace code and materials",
  Agent的写权限为none: "this agent's write permission is set to none",
  当前只允许提出修改方案: "only proposed changes are allowed right now",
  "未声明写入范围，禁止写入": "no write scope is set, so writing is blocked",
  路径不在Agent的写入范围内: "the path is outside this agent's write scope",
  "质询已达两轮且仍未解决，请用户裁决。":
    "This challenge is still unresolved after two rounds and needs your ruling.",
  "数据库版本高于当前应用，拒绝降级打开":
    "This database was created by a newer version of WordHub, so this version can't open it. Update WordHub, then try again.",
  "缺少数据库迁移{0}": "Database migration {0} is missing.",
  "未知运行终态：{0}": "This run ended in an unknown state: {0}",
  "任务不存在：{0}": "This task doesn't exist: {0}",
  待提交的修订不存在: "The revision waiting to be saved doesn't exist.",
  "文件发生外部修改，已保留用户版本：{0}":
    "This file was changed outside WordHub, and your version was kept: {0}",
  文件路径不在项目受控范围内:
    "This file path is outside the project files WordHub manages.",
  不允许访问项目内部数据: "The project's internal data can't be opened.",
  文件路径越过项目根目录: "The file path leads outside the project folder.",
  不允许通过符号链接或junction访问项目文件:
    "Project files can't be opened through a symbolic link or junction.",
  修订缺少artifactId: "The revision is missing artifactId.",
  没有可撤销的修订: "There's no revision to undo.",
  运行失败: "The run failed",
  "章号超出支持范围：{0}":
    "This chapter number is out of the supported range: {0}",
  时间线: "Timeline",
  人物塑造: "Characterization",
  基本事实: "Basic facts",
  常识: "Common sense",
  风格: "Style",
  文稿目录不能为空: "The manuscript folder can't be empty.",
  "文稿目录必须是项目内相对路径：{0}":
    "The manuscript folder must be a relative path within the project: {0}",
  "文稿目录包含非法字符：{0}":
    "The manuscript folder contains characters that aren't allowed: {0}",
  "文稿目录路径过长（最多 120 个字符）":
    "The manuscript folder path is too long (up to 120 characters).",
  "文稿目录层级过深（最多 4 层）":
    "The manuscript folder is nested too deeply (up to 4 levels).",
  "文稿目录不允许包含相对跳转或空段：{0}":
    "The manuscript folder path can't contain “.”, “..”, or empty parts: {0}",
  "文稿目录不允许使用隐藏目录：{0}":
    "The manuscript folder can't be a hidden folder: {0}",
  "文稿目录不能指向系统或依赖目录：{0}":
    "The manuscript folder can't be a system or dependency folder: {0}",
  证据与来源: "Evidence and sources",
  引用真实性: "Citation accuracy",
  术语与符号一致: "Consistent terms and symbols",
  论证与结构逻辑: "Argument and structure",
  格式与规范: "Format and conventions",
  学位论文: "Thesis",
  "期刊/会议论文": "Journal or conference paper",
  发明专利申请: "Invention patent application",
  基金申请书: "Grant proposal",
  定稿本章: "Finalize this chapter",
  只评审: "Review only",
  "写一章（全流程）": "Write a chapter (full workflow)",
  写一章: "Write a chapter",
  "对候选章节做语言、标点和重复表达的润色，不改变情节事实。":
    "Polishes the language, punctuation, and repeated phrasing of a draft chapter without changing the plot.",
  "章节定稿时抽取带正文锚点的待确认事实，并写章节摘要。":
    "When a chapter is finalized, collects pending facts linked to the text and writes a chapter summary.",
  "通过分层问答维护小说目标、大纲和章节验收标准。":
    "Maintains the novel's goals, outline, and chapter acceptance criteria through step-by-step questions.",
  "按一致性清单质询正文和设定中的问题。":
    "Challenges problems in the manuscript and story bible using a consistency checklist.",
  "按照设定集和章节大纲生成小说正文。":
    "Writes the novel's text from the story bible and chapter outlines.",
  检查排版: "Check layout",
  定稿本节: "Finalize this section",
  "写一节（全流程）": "Write a section (full workflow)",
  写一节: "Write a section",
  "对学术文稿做语体、句式、术语统一与格式规范润色，不篡改数据、论点与引用。":
    "Polishes the tone, sentences, terminology, and formatting of academic manuscripts without altering data, arguments, or citations.",
  "章节定稿时抽取带原文锚点的术语、符号、关键论断与概念关系，并写章节摘要。":
    "When a chapter is finalized, collects terms, symbols, key claims, and concept relationships linked to the original text, and writes a chapter summary.",
  "通过分层问答维护学术写作目标、章节大纲、术语规范与验收边界。":
    "Maintains the academic writing goals, chapter outline, terminology rules, and acceptance limits through step-by-step questions.",
  "只读检索项目资料、已有文稿与参考文献，为写作和评审整理带锚点的证据摘要。":
    "Searches project materials, existing manuscripts, and references without changing them, and prepares evidence summaries linked to their sources for writing and review.",
  "按学术评审清单逐类核验文稿的证据来源、引用真实性、术语一致、论证逻辑与规范格式。":
    "Checks the manuscript against an academic review checklist: evidence sources, citation accuracy, consistent terminology, logic of the argument, and formatting.",
  "依据大纲、术语规范与调研证据，在受控文稿目录内撰写学术章节正文。":
    "Writes academic chapters in the manuscript folder, based on the outline, terminology rules, and research evidence.",
  "{0}共 {1} 字，达到约定（{2}），由 {3} 字补写而来":
    "{0} has {1} words, meeting the target ({2}), expanded from {3}",
  "{0}共 {1} 字，达到约定（{2}）":
    "{0} has {1} words, meeting the target ({2})",
  "{0}共 {1} 字，仍少于约定的{2}（{3}）":
    "{0} has {1} words, still short of the target of {2} ({3})",
  "{0}共 {1} 字，仍少于约定的{2}":
    "{0} has {1} words, still short of the target of {2}",
  约定: "Rule",
  决定: "Decision",
  "位置不明:{0} {1}": "Unknown location, line {0}: {1}",
  "位置不明 {0}": "Unknown location: {0}",
  "{0}；其他文件有 {1} 处问题": [
    "{0}; {1} issue in other files",
    "{0}; {1} issues in other files",
  ],
  "{0}已修正，可以编译，没有超宽内容":
    "{0} was fixed and compiles, with nothing running past the margins",
  "{0}可以编译，没有超宽内容":
    "{0} compiles, with nothing running past the margins",
  "{0}排版修正没有完成，仍有 {1} 处问题": [
    "{0} wasn't fully fixed: {1} layout issue left",
    "{0} wasn't fully fixed: {1} layout issues left",
  ],
  "{0}修正两轮后仍有 {1} 处问题": [
    "{0} still has {1} issue after two rounds of fixes",
    "{0} still has {1} issues after two rounds of fixes",
  ],
  "{0}还有 {1} 处排版问题，已交给编辑修正": [
    "{0} has {1} layout issue, passed to the Editor to fix",
    "{0} has {1} layout issues, passed to the Editor to fix",
  ],
  "{0} 等 {1} 个文件": [
    "{0}, and others ({1} file in all)",
    "{0}, and others ({1} files in all)",
  ],
  "工作流{0}，写入 {1}": "Workflow status: {0}; files written: {1}",
  "工作流{0}，没有写入文件": "Workflow status: {0}; no files written",
  "{0}，还有 {1} 条质询未解决。": [
    "{0}; {1} challenge still unresolved.",
    "{0}; {1} challenges still unresolved.",
  ],
  "{0} 无法编码这些字符：{1}。请改用 UTF-8，或先修改这些字符。":
    "{0} can't encode these characters: {1}. Use UTF-8 instead, or change these characters first.",
  "没有找到主文件 {0}": "couldn't find the main file {0}",
  没有找到主文件: "couldn't find the main file",
  "未检测到上下文长度，可手动填写（{0}）":
    "Couldn't detect the context length, so enter it yourself. Reason: {0}",
  "OpenAI 类接口通常需要 Base URL 以 /v1 结尾":
    "OpenAI-compatible APIs usually need a base URL that ends in /v1",
  "接口或模型不存在（HTTP {0}）": "The API or model doesn't exist (HTTP {0})",
  接口返回的不是JSON: "The API didn't return JSON",
  "MOBI/AZW3 暂不支持，可先用 Calibre 转成 EPUB":
    "MOBI and AZW3 aren't supported yet; convert the file to EPUB first, for example with Calibre",
  "旧版 .doc 暂不支持，请另存为 .docx":
    "old .doc files aren't supported yet; save the file as .docx",
  "不支持的文件类型 {0}。支持：{1}":
    "This file type isn't supported: {0}. Supported types: {1}",
  文稿摘要: "Manuscript summaries",
  章节摘要: "Chapter summaries",
  已确认记录: "Confirmed records",
  已确认事实: "Confirmed facts",
};
