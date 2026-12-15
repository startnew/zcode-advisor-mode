---
description: 配置顾问模式：选择顾问模型和优先级，生成顾问子代理。短命令，等同于 /advisor-mode:setup。
---
<!-- advisor-mode:managed -->
为用户配置顾问模式。加载技能 `advisor-mode-setup`（由插件 advisor-mode 提供）并严格按它执行。

要点：
- 先用 ListModels 列出当前可用的模型，再让用户选，不要替用户猜模型 id。
- 至少配置一个顾问，最多三个，按优先级依次生成 `advisor`、`advisor-2`、`advisor-3`。
- 生成的是用户目录 `~/.zcode/agents/` 下的子代理文件。目标位置已有同名文件且不是本插件生成的时，停下来问用户，不要覆盖。
- 还要在 `~/.zcode/commands/` 下生成四个短命令 `/advisor`、`/advisor-off`、`/advisor-setup`、`/advisor-uninstall`（带管理标记，同名文件不覆盖）。
- 配置完成后做一次连通性测试，并告诉用户怎么使用：把短命令 `/advisor`（完整写法 `/advisor-mode:advisor`）和任务写在同一条消息里；它只对这条消息生效，之后不带命令的消息不会主动咨询顾问。
