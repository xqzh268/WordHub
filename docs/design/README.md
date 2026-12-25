# 文枢桌面壳设计说明

目标：简洁、优雅、文艺，让人感觉“在洁净的环境、有质感的纸张上创作”。设计依据见 [research/ui-ux-design.md](../research/ui-ux-design.md)。

| 宣纸 | 墨 |
|---|---|
| ![宣纸主题](screenshots/workspace-light.jpg) | ![墨主题](screenshots/workspace-dark.jpg) |

质询线程展开 · 首次启动 · @ 选择 · 设置页：

![质询线程](screenshots/workspace-light-thread.jpg)
![首次启动](screenshots/empty-light.jpg)
![@ 选择](screenshots/mention-popover.jpg)
![设置](screenshots/settings-light.jpg)

> 截图由 `npm run build:desktop && node scripts/design-shots.mjs` 用真实 Electron 渲染生成（演示数据，`WORDHUB_DEMO=1`）。

## 设计语言

一整块底色，稿纸和浮层亮一档；分区靠留白和浅底，不画分割线与描边。按钮默认只有文字，一屏只留一个实心的朱砂按钮。Agent 用身份色区分：侧栏是小圆点，对话里是带颜色的名字。动效只做透明度与不超过 8px 的位移，并尊重系统“减少动态效果”。

字体配对、字阶、中英文段落、颜色与圆角的完整规定见[中英文字体与排版规范](typography.md)，取值都在 [tokens.css](../../apps/desktop/src/renderer/styles/tokens.css)，由 `styles.test.ts` 检查。

## 已实现

自绘标题栏（窗口控制按钮随主题变色）、导航轨与可拖拽三栏、会话栏与 Agent 列表、群聊（工具调用折叠行、质询线程、审批卡、流式墨点光标、@ 选择器与键盘操作）、纸面（章节排版、作者浅底、评审边注）、设置页（主题、阅读字体、模型分配展示）、亮 / 暗 / 跟随系统主题。

## 尚未实现

| 项 | 计划 |
|---|---|
| Windows 11 Mica 材质 | M5，需在真机上验证效果 |
| 命令面板（Ctrl+K） | M5 |
| 纸面编辑（ProseMirror） | M5 |
| 分栏宽度记忆 | M1 界面接线时一并做 |
| 真实数据接线（会话、消息、章节） | M1，见 [m1-plan.md](../m1-plan.md) |

## 预览数据

`?demo=1`（或环境变量 `WORDHUB_DEMO=1`）载入[演示数据](../../apps/desktop/src/renderer/lib/demo.ts)，用来检视群聊与纸面的各种状态；正常启动不会载入。
