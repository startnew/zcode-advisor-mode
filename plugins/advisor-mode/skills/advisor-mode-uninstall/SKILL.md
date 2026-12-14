---
name: advisor-mode-uninstall
description: "卸载 ZCode 顾问模式生成的顾问子代理时使用：只删除用户目录 ~/.zcode/agents/ 下带有 advisor-mode:managed 标记的文件，删除前列给用户确认。用户说「卸载顾问」「删除顾问子代理」或执行 /advisor-uninstall 时使用。"
---

# 卸载顾问模式生成的顾问子代理和短命令

本插件会在两个位置生成文件：

- 顾问子代理：用户主目录下的 `.zcode/agents`（下面写作 `~/.zcode/agents`）。
- 短命令：用户主目录下的 `.zcode/commands`（下面写作 `~/.zcode/commands`），四个文件 `advisor.md`、`advisor-off.md`、`advisor-setup.md`、`advisor-uninstall.md`。

## 第 1 步：找出本插件生成的文件

列出这两个目录下的 `*.md`，逐个读正文。只有正文里含有 `advisor-mode:managed` 标记的文件才是本插件生成的。短命令的四个文件正文里同样带 `<!-- advisor-mode:on -->` 或 `<!-- advisor-mode:off -->` 之类的标记，以 `advisor-mode:managed` 为准。

没有带标记的文件：告诉用户没有需要删除的东西，结束。

## 第 2 步：列给用户确认

把要删除的文件逐个列出来（完整路径，以及各自的模型或用途），用 `AskUserQuestion` 请用户确认。

同名但不带标记的文件（例如用户手写的 `advisor.md` 或 `~/.zcode/commands/advisor.md`）是用户自己的，不在删除范围内。如果存在这样的文件，单独列出来并说明它们不会被删。

## 第 3 步：删除并汇报

用户确认后，只删除第 2 步列出的带标记文件。逐个删，不要用通配符。

汇报删了哪些文件。提醒用户：当前已经打开的会话可能仍然列着这些顾问，短命令也要新开会话才会从菜单消失。
