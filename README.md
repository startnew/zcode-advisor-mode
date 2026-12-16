# zcode-advisor-mode

ZCode plugin marketplace hosting **Advisor Mode** (顾问模式): a cheap executor model consults stronger reviewer subagents at the key points of a task.

- 中文说明：[plugins/advisor-mode/README_CN.md](plugins/advisor-mode/README_CN.md)
- English: [plugins/advisor-mode/README.md](plugins/advisor-mode/README.md)
- Changes: [CHANGELOG.md](CHANGELOG.md)

## Install

In ZCode, open **Settings → Plugin Management → Discover**, click **+**, and add this repository (or a local clone's directory). Install **Advisor Mode**, start a new session, and run `/advisor-mode:setup`. This first run also creates the short commands (`/advisor`, `/advisor-off`, `/advisor-setup`, `/advisor-uninstall`); once they exist and no same-named file of your own shadows them, either spelling works.

在 ZCode 的 **设置 → 插件管理 → 发现** 里点 **+** 添加本仓库（或克隆到本地的目录），安装 **Advisor Mode**，新开会话后执行 `/advisor-mode:setup`。这一次运行同时会生成四个短命令（`/advisor`、`/advisor-off`、`/advisor-setup`、`/advisor-uninstall`）；等它们生成、且没有被你自己的同名文件占用时，两种写法都能用。

Three optional switches in the plugin settings, all off by default: **enforce final review** (a turn that edited files must consult an advisor before it may end; hook-enforced), **attach transcript** (experimental: an excerpt of the real conversation is appended to each advisor call, read read-only from ZCode's own session database; hook-enforced), and **full transcript** (experimental: the advisor can read the complete current-session record, including all tool calls and results, through a read-only helper script; hook-enforced instruction). Everything else the plugin does is prompt guidance the executor may skip. Full feature and settings tables, privacy notes and limits are in the plugin READMEs above.

插件设置里有三个可选开关，默认都关闭：**强制终审**（改过文件的一轮必须在结束前咨询顾问；由钩子强制）、**随简报附上真实对话**（实验功能：只读地从 ZCode 会话数据库取出当前会话的摘录，附在每次顾问调用后面；由钩子强制）和**完整对话**（实验功能：顾问可通过只读脚本读取本次会话的完整记录，包括所有工具调用和结果；由钩子附加说明）。插件其余行为都只是提示词指引，执行者可以跳过。完整的特性表、开关对比表、隐私说明和限制见上面两份插件说明。

## Credits

The idea comes from the **Advisor** feature of [MiniMax Code](https://github.com/MiniMax-AI/minimax-code) (MIT, Copyright 2026 MiniMax Code), the hook-gate idea from [advisor-mode-for-zcode](https://github.com/jannotix/advisor-mode-for-zcode) (Apache-2.0), and the check for work beyond the request from [ponytail](https://github.com/DietrichGebert/ponytail) (MIT, Copyright (c) 2026 DietrichGebert). No code or prompts were copied from any of them. See [NOTICE](NOTICE) for the full attribution.

思路来自 [MiniMax Code](https://github.com/MiniMax-AI/minimax-code) 的 **Advisor** 功能（MIT，Copyright 2026 MiniMax Code），Hook 关卡的想法来自 [advisor-mode-for-zcode](https://github.com/jannotix/advisor-mode-for-zcode)（Apache-2.0），「是否超出用户要求」的审阅维度参考了 [ponytail](https://github.com/DietrichGebert/ponytail)（MIT，Copyright (c) 2026 DietrichGebert）。没有复制其中任何代码或提示词。完整归属声明见 [NOTICE](NOTICE)。

## License

MIT, see [LICENSE](LICENSE).
