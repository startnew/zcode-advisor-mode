---
name: advisor-mode-setup
description: "配置 ZCode 顾问模式时使用：列出可用模型，让用户选顾问模型和优先级，在用户目录 ~/.zcode/agents/ 下生成 advisor、advisor-2、advisor-3 顾问子代理，并做一次连通性测试。用户说「设置顾问」「配置顾问模式」「添加顾问模型」或执行 /advisor-setup 时使用。"
---

# 配置顾问模式

你要为当前用户生成顾问子代理：便宜的执行模型干活，这些顾问在关键节点审阅。每个用户的模型 id 都不同，所以顾问文件必须按用户的选择现场生成。

模板在本技能目录的上一级再上一级：`templates/advisor.md`（相对加载本技能时给出的 Base directory，即 `../../templates/advisor.md`）。先把它读出来，后面所有顾问文件都从它生成，不要凭记忆重写规则。

## 第 1 步：列出可用模型

调用 `ListModels`。记下每个模型的完整 id（形如 `提供方/模型名`）和它支持的推理档位。标记为 disabled 的模型不能选。

如果 `ListModels` 不可用，停下来告诉用户无法获取模型列表，并说明可以手动按模板创建 `~/.zcode/agents/advisor.md`。不要猜模型 id。

## 第 2 步：请用户选择

用 `AskUserQuestion` 一次问完下面几项，选项来自第 1 步的列表：

1. 第一优先顾问用哪个模型（必选）。建议选列表里推理能力最强的。
2. 要不要第二优先、第三优先顾问（可选），各用哪个模型。用得多时只在第一优先顾问不可用时才会用到它们。
3. 顾问的推理强度：`max`、`high`，或「按模型默认、不单独设置」。

选择推理强度时把代价告诉用户：档位越高建议越细，但单次咨询越贵。一次大型任务的实测中，`max` 档的一次咨询用了约 25 万 token。

用户没有特别要求时，第一优先顾问配 1 个即可，不要替用户加到 3 个。

## 第 3 步：生成顾问文件

目标目录是用户主目录下的 `.zcode/agents`（下面写作 `~/.zcode/agents`）。不存在就创建。

按优先级依次生成，文件名和 `name` 相同：

| 优先级 | 文件 | name |
|---|---|---|
| 第一 | `advisor.md` | `advisor` |
| 第二 | `advisor-2.md` | `advisor-2` |
| 第三 | `advisor-3.md` | `advisor-3` |

每个文件都这样生成：

- **目标文件已存在时先读它。**
  - 正文里含有 `advisor-mode:managed` 标记：这是本插件以前生成的。告诉用户将被覆盖，用户同意后再写。
  - 没有这个标记：这是用户自己的文件。停下来，告诉用户本插件不覆盖它，请用户决定是改名、移走，还是放弃安装。不要自作主张。
- **替换模板里的占位符**：`{{NAME}}`、`{{DESCRIPTION}}`、`{{MODEL_ID}}`、`{{THOUGHT_LEVEL_LINE}}`。
  - `{{DESCRIPTION}}` 必须写明是第几优先顾问，以及完整模型 id，例如 `第一优先顾问（模型 <id>）。`。执行模型靠 description 知道每个顾问是什么模型。
  - `{{THOUGHT_LEVEL_LINE}}`：用户选的档位在该模型支持的档位里时，换成 `thoughtLevel: <档位>`；该模型只有 `enabled`/`disabled` 这类开关型档位，或用户选了「不单独设置」时，换成空行。不要写入模型不支持的档位。
- 模板的正文原样保留，包括第一行的 `<!-- advisor-mode:managed -->` 标记。

写文件只能用 UTF-8 编码、LF 换行。

## 第 4 步：连通性测试

调用第一优先顾问 `advisor` 做一次测试。请求里写明：这是安装后的测试，没有真实任务，不要调用任何工具，不要读取任何文件，只回复「在线」两个字，并确认它收到了审阅规则。

- 它回复了：测试通过。
- 返回找不到该子代理类型：新建的子代理文件可能要新开会话才会出现。如实告诉用户新开一个会话再试，不要说配置失败。
- 调用报错（模型 id 无效、额度不足、限流等）：如实把错误告诉用户，回到第 2 步请用户换一个模型。不要声称配置成功。

## 第 5 步：生成短命令

插件命令在菜单里总是带插件名前缀（`/advisor-mode:advisor` 等），因为 ZCode 给插件命令自动加前缀，改不了。为了少打字，在用户命令目录下生成四个短命令，文件名就是命令名：

| 文件 | 命令 | 等同 |
|---|---|---|
| `advisor.md` | `/advisor` | `/advisor-mode:advisor` |
| `advisor-off.md` | `/advisor-off` | `/advisor-mode:off` |
| `advisor-setup.md` | `/advisor-setup` | `/advisor-mode:setup` |
| `advisor-uninstall.md` | `/advisor-uninstall` | `/advisor-mode:uninstall` |

- 目录：用户主目录下的 `.zcode/commands`（写作 `~/.zcode/commands`）。不存在就创建。ZCode 也扫描 `~/.agents/commands`，不要往那里写。
- 四个文件的内容是插件里现成的模板，**原样复制**，不要改写：`templates/short-commands/` 下同名的四个文件（相对加载本技能时给出的 Base directory，即 `../../templates/short-commands/<文件>`）。
- 四个文件正文里都带 `advisor-mode:managed` 标记，卸载时要一起删。
- 目标文件已存在时先读它：
  - 带 `advisor-mode:managed` 标记：是本插件以前写的，直接覆盖。
  - 不带标记：这是用户自己的命令，**不要覆盖**，跳过这一个，并告诉用户该短名已被占用、可以继续用 `/advisor-mode:<原名>`。
- 同名时 ZCode 保留先发现的用户命令；短命令和插件命令名字不同，互不遮蔽。

写文件只能用 UTF-8 编码、LF 换行。

## 第 6 步：汇报

告诉用户：

- 生成了哪些文件（完整路径），每个顾问用的模型和推理强度。
- 怎么开启：短命令 `/advisor`（完整写法 `/advisor-mode:advisor`），然后用 `/model` 把主模型切成便宜的执行模型。
- 怎么关闭：`/advisor-off`（完整写法 `/advisor-mode:off`）。
- 怎么卸载：`/advisor-uninstall`（完整写法 `/advisor-mode:uninstall`），它只删除带管理标记的文件。
- 短命令要新开会话或下一个回合才会出现在 `/` 菜单里；在那之前直接输入命令名也能用。
- 局限要如实说：顾问看不到完整对话，只能看到执行模型写的简报；「不修改文件」靠提示词约束，顾问有 Bash 权限；什么时候咨询由执行模型判断，没有强制机制。
