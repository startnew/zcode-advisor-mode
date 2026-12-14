---
description: 卸载顾问模式生成的顾问子代理和短命令（只删除本插件生成的文件）。短命令，等同于 /advisor-mode:uninstall。
---
<!-- advisor-mode:managed -->
为用户卸载顾问模式生成的顾问子代理。加载技能 `advisor-mode-uninstall`（由插件 advisor-mode 提供）并严格按它执行。

要点：
- 只删除用户目录 `~/.zcode/agents/` 和 `~/.zcode/commands/` 下带有本插件管理标记的文件。
- 删除之前先把要删的文件列给用户确认。
- 不带管理标记的同名文件是用户自己的，不要删。
