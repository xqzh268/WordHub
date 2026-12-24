# 文档索引

更新日期：2026-12-23。

日常使用与启动见[根README](../README.md)，当前实现与验收边界见[M5进展](m5-progress.md)和[M4进展](m4-progress.md)。下面的历史报告保留当时的结论与样本数，不代表最新代码已经通过同样的真实模型验收。

## 当前开发

- [论文质量回路](thesis-quality-plan.md)：写后编译、台账同步与局部修改的设计和退出条件。
- [检索评测集](retrieval-eval.md)：标注样本、现状基线与候选方案对照。
- [章节字数](chapter-length-plan.md)：按约定的字数补写，试验、设计和退出条件。
- [项目决定](m8-3-decisions-plan.md)：跨会话生效的作者决定，设计和退出条件。
- [会话滚动摘要](m8-1-summary-plan.md)：逐条登记约定与决定的设计和退出条件。
- [M8.1 设计](m8-1-plan.md)：按窗口分配预算、运行内压缩与会话摘要，含退出条件。
- [M8 计划](m8-plan.md)和[实施进展](m8-progress.md)覆盖会话接续、跨对话记忆、Agent 通信、调度与恢复验收。

- [M7计划](m7-plan.md)：学术写作（学位论文、专利、期刊/会议、基金）的两条交付轨道、阶段与 Tectonic spike。
- [M7.5 学位论文端到端验收](m7-5-acceptance.md)：用真实代码仓写第四章并导出 PDF，含上下文实测与未覆盖范围。
- [M6计划](m6-plan.md)、[M6进展](m6-progress.md)：参考库（书架 + 文献管理器）与图谱的范围、已做与未验证。
- [M5进展](m5-progress.md)：M5.1纸面编辑、受控保存、冲突保护和撤销，M5.2导出、M5.3自建Agent表单的实现与验证边界。

- [M4进展](m4-progress.md)：M4.1–M4.7实现与真实回归、文风（“AI味”）实验、待办。
- [多服务商与模型选择验收](providers-acceptance.md)：服务商/密钥/价格策略、CC Switch 导入、中转渠道真实模型验收与未验证项。
- [M3进度与裁决时序修复](m3-progress.md)：当前修复状态与历史记录。
- [P1小说核心闭环计划](p1-plan.md)：总体范围与里程碑。
- [M3二次验收与M4拆分](m3-acceptance-2.md)：裁决时序缺陷、独立中立评测与M4.1–M4.7验收目标。
- [《长安夜》样例说明](../examples/长安夜/README.md)：回归fixture用途和扩写边界。

## 历史实现与验收

| 阶段 | 记录 |
|---|---|
| P0 | [契约](p0-contracts.md)、[技术spike](p0-spikes.md) |
| M0 | [桌面壳报告](m0-report.md) |
| M1 | [计划](m1-plan.md)、[报告](m1-report.md)、[验收](m1-acceptance.md) |
| M2 | [计划](m2-plan.md)、[验收](m2-acceptance.md) |
| M2.1 | [计划](m2-1-plan.md)、[报告](m2-1-report.md)、[验收](m2-1-acceptance.md) |
| M3 | [计划](m3-plan.md)、[检查点](m3-checkpoint.md)、[初次验收](m3-acceptance.md)、[二次验收](m3-acceptance-2.md) |

## 设计与架构依据

- [领域词汇](../CONTEXT.md)与[ADR：P0契约](adr/0001-p0-contracts.md)。
- [打包、发版与自动更新说明](release.md)：GitHub Release 发版流程、产物校验与客户端自动更新说明。
- [调研总览](research/README.md)：产品路线和当时的技术选择；当前交付以根README及进展报告为准。
- [设计索引](design/README.md)：桌面布局与设计素材。
- [贡献指南](../CONTRIBUTING.md)、[CLA](../CLA.md)与[许可](../LICENSE)。


