# Advisor Mode for ZCode

> **Status: release candidate (0.2.0).** Verified on Windows 10 with ZCode 0.17.3 and Node 24 only; the clean-environment install chain (install → setup → restart → upgrade → uninstall) has been run. "Attach transcript" reads ZCode's own session database and is off by default.

Let a cheap model do the work, and a stronger model check it.

Put `/advisor` (or the full spelling `/advisor-mode:advisor`) in the same message as your task. For that one request, the main model (the executor) hands its work to a stronger "advisor" subagent at four points: before substantive work, when stuck, before changing approach, and when it believes the task is complete. The advisor checks the work against your own words, points out work beyond what you asked for, names risks, and gives checks you can run right now. The executor still delivers the final result. Advisor mode applies only to the message that carries the command; later messages without it do not consult an advisor.

The idea is inspired by the **Advisor** feature of [MiniMax Code](https://github.com/MiniMax-AI/minimax-code) (`/advisor` / `--advisor`, pairing a second model for architectural review). MiniMax Code is MIT-licensed, Copyright 2026 MiniMax Code. This plugin is **not** a copy: no MiniMax Code source file, prompt or code snippet was used. What it borrows is the concept — a cheap executor that consults a stronger model at defined points — and it is implemented here with ZCode's own subagent and hook mechanisms, so it works without a second provider slot.

The optional "enforce final review" gate borrows the idea of lifecycle gates built from hooks from [advisor-mode-for-zcode](https://github.com/jannotix/advisor-mode-for-zcode) (Apache-2.0). That project is not copied either; only the idea of blocking a stop is shared, and the gate here is implemented independently.

The check for work beyond the user's request (unrequested abstractions, dependencies, files or process) is inspired by [ponytail](https://github.com/DietrichGebert/ponytail) (MIT, Copyright (c) 2026 DietrichGebert). No ponytail source, prompt, or asset is included here.

How it differs from advisor-mode-for-zcode: that plugin is always on for every session once enabled, has a single advisor, reviews the diff itself, and pins the model to the author's own account. This plugin is switched on per request (the message that runs the command), supports several advisors with fallback by priority, reviews whether every requirement in the user's own words was met, and lets you choose the models at setup.

## What it is for

- **Many requirements in one message**: the executor is likely to drop one of them.
- **Plan first, then act**: multi-file changes are expensive to redo when the direction is wrong.
- **Repeated debugging**: flaky tests, performance problems.
- **Fast model works, strong model checks**: pick a cheap executor and spend the strong model's quota only at the key points.

One-step tasks (fixing a sentence, explaining an error) normally do not trigger a consultation.

## Features at a glance

| Feature | What it does | On by default | Who enforces it |
|---|---|---|---|
| Advisor mode | The executor consults a stronger subagent at four points: before substantive work, when stuck, before changing approach, when it believes the task is done | Off by default; on only for the message that runs `/advisor` or `/advisor-mode:advisor` | Prompt only — the executor decides; a cheap model may skip it |
| Up to 3 advisors, fallback by priority | `advisor` first; on failure the next one in turn (quota, rate limit, error). You can also name an advisor, or ask a second one when you disagree on substance | Configured at setup | Prompt only |
| Reply prefix and advice section | In a reply to the message that runs the command, the reply starts with `咨询顾问（<advisor> / <model>）`; advice that changed the work is quoted verbatim under `顾问建议` | On for that message | Prompt only |
| **Enforce final review** | On a turn whose prompt runs the command, files edited with file-writing tools must be followed by an advisor consultation before the turn may end; otherwise it is sent back once | Off (setting `enforceFinalReview`) | **Hook — blocks the stop once per turn**; changes made through Bash are invisible, and any hook error lets the turn end |
| **Attach the real conversation** | An excerpt of the current conversation (read-only from ZCode's session database) is appended to each advisor call | Off (setting `attachTranscript`) | **Hook — added automatically while on**; if it does not fit or cannot be read, the call goes through unchanged |
| Short commands | `/advisor`, `/advisor-off`, `/advisor-setup`, `/advisor-uninstall`, written to `~/.zcode/commands/` | Created by setup | — |

Read that fourth column carefully: only the two hook features are enforced by the program, and even they are bounded (one block per turn, fail-open). The other three are instructions to the executor, and a weak or distracted executor can ignore them — which is exactly what "Enforce final review" exists to close for the finish line.

### The two settings, and how they differ

| | Enforce final review | Attach the real conversation |
|---|---|---|
| Setting key | `enforceFinalReview` | `attachTranscript` |
| Where | Settings → Plugin Management → Advisor Mode → Advanced | Same page |
| Default | `false` | `false` (experimental) |
| Needs `node` on PATH | Yes | Yes, and a Node that supports `node:sqlite` |
| When it acts | At the moment the turn tries to end | At the moment the executor calls an advisor |
| What it changes | Blocks the stop once and asks for a consultation | Rewrites that one advisor call, adding an excerpt |
| Independent? | Yes — turning one on does not turn on the other | Yes |
| Cost | When a turn edited files and has not consulted since, it can add one consultation and its cost/time | The excerpt body is capped at about 16KB, plus a little wrapping; that is not a cap on the whole advisor request, and the excerpt is cut first when the 32KB hook output cap is tight |
| Failure behaviour | Lets the turn end | Lets the call through unchanged |

### How to change them

Two ways, and they are not merged: the settings page (or hand-editing the config file it writes) is one source, and `flags.json` is a separate override.

| Way | What to do | Note |
|---|---|---|
| Settings page (recommended) | Settings → Plugin Management → Advisor Mode → Advanced, toggle the switch | ZCode writes the value into `~/.zcode/cli/config.json` under `plugins.options` |
| Config file, by hand | Edit this plugin's entry under `plugins.options` in `~/.zcode/cli/config.json` | The same storage the settings page writes; the hook only reads it |
| Override file | Put `{"enforceFinalReview": true, "attachTranscript": false}` in `flags.json` in `~/.zcode/cli/plugins/data/advisor-mode@advisor-mode-plugins/` | **As soon as this file is valid it wins as a whole**: a key you leave out counts as `false`, and nothing is merged from the config file |

All of them take effect at the **next hook run**. A new session is only needed after changing an advisor file, not for the switches. The diagnostic log's `flagSource` field records which source answered (`flags-file` or `zcode-config`); see "How the settings reach the hook" below for the exact resolution order.

## Install

1. In ZCode, open **Settings → Plugin Management → Discover**, click **+**, and add this repository (GitHub repository, or a local clone's directory).
2. Find **Advisor Mode** in the marketplace list and click **Get / Install**.
3. **Start a new session** and run `/advisor-mode:setup` — the long spelling, because the short `/advisor-setup` does not exist until this first run creates it. The executor lists the models available to you, asks which ones to use as advisors and in which order, generates the advisor subagents and the four short commands in your user directory, and runs a connectivity test. Each user does this once.
4. Switch the main model to a cheap executor with `/model`. To consult advisors on a task, put `/advisor` (or `/advisor-mode:advisor` before setup has created the short command) in the same message as the task; messages without it do not call an advisor.

![Setup lists available models and asks for the first-priority advisor](docs/images/setup-choose-models.png)

*Setup: the executor lists the available models and asks you to choose advisor models and priority (the app UI shown in the screenshots is Chinese).*

## Commands

ZCode prefixes every plugin command with the plugin name, and that prefix cannot be turned off inside the plugin. To save typing, `/advisor-mode:setup` also writes four short user-level commands into `~/.zcode/commands/` (they carry this plugin's marker, so uninstall removes them):

| Short command | Same as | Effect |
|---|---|---|
| `/advisor` | `/advisor-mode:advisor` | Turn advisor mode on for the message that contains the command (put it in the same message as the task) |
| `/advisor-off` | `/advisor-mode:off` | Turn advisor mode off explicitly (a later message without `/advisor` already turns it off) |
| `/advisor-setup` | `/advisor-mode:setup` | Choose advisor models and priority, generate the advisor subagents |
| `/advisor-uninstall` | `/advisor-mode:uninstall` | Delete the advisor subagents and short commands this plugin generated |

The short commands are plain user commands, not plugin commands. Four consequences:

- **They exist only after setup has run**, and a new session is what makes them appear in the `/` menu.
- **Plugin upgrades do not update them.** After upgrading the plugin, run `/advisor-setup` again (or `/advisor-mode:setup`) to refresh the four files.
- **A file you already have under the same name wins.** Setup never overwrites a command file that lacks this plugin's marker; it skips that one and tells you, and the long spelling keeps working.
- **Remove the plugin's files before uninstalling the plugin.** Once the plugin is gone, its uninstall skill is gone too, so the four short commands (and the advisor subagents) would be left behind. Run `/advisor-uninstall` first.

Both spellings work once setup has run and the short file is not shadowed by a same-named file of your own. Before that first run, only the long spelling exists. Put the command in the same message as your task: it applies only to that message, and a plain follow-up message does not consult an advisor.

## Enforce final review (optional)

Off by default. Turn on **Enforce final review** under **Settings → Plugin Management → Advisor Mode → Advanced**. On a turn whose prompt contains `/advisor` or `/advisor-mode:advisor`, if the executor edited files with file-writing tools it must consult an advisor after the last edit before the turn may end; otherwise it is sent back once and told to consult first. The next prompt without the command is not gated.

- Turns without edits, and turns whose prompt does not contain `/advisor` or `/advisor-mode:advisor`, are not affected.
- At most one block per turn. If the executor still does not consult, the next stop is allowed.
- The gate is on only for the turn whose prompt carries the command; the next user prompt without it turns the gate off. Running `/advisor-off` also turns it off.
- The hook keeps its state in a per-session file: `/clear` deletes it, while `/compact` keeps it (the hook only resets on `clear`).
- On a turn whose prompt carries the command, one extra line of context tells the executor that advisor mode and the gate are active.
- Files changed through Bash commands are invisible to the hook and are not gated.
- Calling an advisor returns only a launch acknowledgement right away. The hook counts the consultation when the call is made; it does not check that the advisor actually answered.

## Attach the real conversation to the brief (optional, experimental)

Off by default. With "Attach transcript" on, each time the executor calls an advisor the hook appends an **excerpt** of the real conversation after the brief the executor wrote, so the advisor no longer depends only on the executor's retelling.

**Where the excerpt comes from.** ZCode's session database (`~/.zcode/cli/db/db.sqlite` by default). The hook opens it **read-only**, runs all its queries in one read transaction (a consistent snapshot even while ZCode writes), queries **only the current session**, and closes it again. Nothing is written, no other session is read. (ZCode does give hooks a `transcript_path`, but in the versions I tested that file holds just one line and is empty before an advisor call, so it cannot serve this purpose.)

- **It is an excerpt, not the whole conversation.** Hook output is capped at 32768 bytes and the whole replaced request has to pass through it. The executor's brief is never trimmed; the excerpt is at most 16KB and the total must stay under the cap, so the excerpt is cut first. When the brief alone fills the cap, the call goes through unchanged.
- **What is kept, in order**: the user's own words (verbatim, the latest instruction and the original task always survive), earlier advisor replies (a launch acknowledgement does not count), background notifications, then the newest assistant and tool steps. Tool inputs and outputs keep only a few hundred bytes at each end. The executor's reasoning, system prompts and expanded command bodies are not included.
- **Redaction is best effort, not a guarantee.** Only secret shapes with a distinctive prefix are masked (`sk-`, `Bearer `, `ghp_`, `AKIA`, the value after `api_key=`). Only the excerpt is processed; the executor's brief is not rewritten.
- **On any error or overflow the call goes through unchanged.** If the session id is missing, the database cannot be opened or queried, nothing usable is found, or it does not fit, the advisor call is made as the executor wrote it and nobody is notified. `hook-debug.log` in the data directory records the outcome of each call.
- **The excerpt is not saved to disk.** It exists only for the duration of that one hook run; it is not written to the plugin's state or log, only its size and counts are.
- **The database holds every session and may hold keys.** The hook reads only the current session, but that session may itself contain secrets; the redaction above is the only protection.
- Independent of "Enforce final review": turning on one does not turn on the other.

## Advisor priority

You can configure 1 to 3 advisors: `advisor` (first priority), `advisor-2`, `advisor-3`. The executor consults one at a time: the first-priority advisor first, and the next one only when the call fails (quota exhausted, rate limited, error, no response). If all of them fail, the executor continues on its own judgement and tells you so.

Whether a plan "has quota" is determined by trying: with quota the first call succeeds; without quota one failed call is wasted first. The plugin does not query your plans' remaining quota.

![Setup confirms priority, file, model and reasoning level](docs/images/setup-confirm-advisors.png)

*Setup confirms the advisor files, models and reasoning level in priority order.*

## What you will see in replies

In a reply to a message that ran `/advisor` or `/advisor-mode:advisor`, the executor starts with a line such as `咨询顾问（advisor / <model>）`, naming the advisor and model that actually answered, including any fallback. When the advice changed what the executor did, a `顾问建议` section with the advice verbatim is appended to the reply. Replies to later messages without the command do not carry this line.

![The advisor running in its own panel with the brief it received](docs/images/advisor-review-panel.png)

*When the executor calls an advisor, the advisor runs in its own panel, showing the brief it received and the model in use.*

## Limitations (please read)

- **By default the advisor does not see the conversation.** It only sees the brief the executor writes. The executor is told to quote your words verbatim and paste command output as is, but if it misread the task, the brief can be wrong too. As a compensation, the advisor may read files on disk to verify; with "Attach transcript" on, an excerpt of the conversation with a length cap is added automatically.
- **When to consult is the executor's call.** By default there is no enforcement and a cheap model may skip consultations. With "enforce final review" on, the consultation before finishing is forced; the other three points still rely on the executor.
- **Long conversations may drift.** The guidance is injected only in the message that runs `/advisor`; a later plain message does not carry it. With "enforce final review" on, the turn whose prompt carries the command gets one extra reminder line, but whether the executor follows it depends on the executor model.
- **A single consultation can be expensive.** The advisor reasons and may read project files. In one large real task, a single consultation used about 250K tokens and took 6 min 40 s at the `max` reasoning level. Choose a lower level at setup to reduce this.
- **Subagent definitions are fixed when a session starts.** After changing the advisor files, start a new session.

## Dependencies, permissions and side effects

| Item | Details |
|---|---|
| Network | The plugin itself makes no network requests. When an advisor runs, a model request goes to **the provider of the model you chose**, containing the executor's brief (your words and pasted tool output). With "Attach transcript" on, the request also contains an excerpt of the conversation. Check who provides your advisor model before working on sensitive material. |
| Models | Needs at least one model in your ZCode that can serve as a subagent. The plugin handles no API keys. |
| File writes | `/advisor-mode:setup` writes `advisor.md`, `advisor-2.md`, `advisor-3.md` (as many as you configure) into `~/.zcode/agents/`, and the four short commands into `~/.zcode/commands/`. If a file with the same name exists there without this plugin's marker, it is not overwritten; you are asked first. These copies are not refreshed by plugin upgrades: rerun setup after upgrading. |
| Command execution | The advisor subagent has the `Read` and `Bash` tools. "Do not modify files" is enforced by the prompt only and is **not a sandbox**: Bash can technically write files. With either setting on, the hooks run the bundled `scripts/advisor-hook.mjs`, which needs `node` on PATH. |
| Hooks | 5 in total (session start, prompt submit, after file writes and subagent calls, before subagent calls, before stopping). **With both settings off they do nothing except write one diagnostic line per session start** and inject nothing into the conversation. "Enforce final review" uses 4 of them: one reminder line on a turn whose prompt runs the command, and one block of the stop when files were edited and no advisor was consulted afterwards. "Attach transcript" uses the remaining one: before the executor's advisor call, it merges the excerpt into that call's input. |
| Hook file writes | One diagnostic line in the plugin data directory at every session start. With either setting on, also a per-session state file and the rest of the diagnostic log `hook-debug.log`. The log records event names, tool names, byte sizes and decisions only, **never conversation content**. If no plugin data directory is provided, the system temp directory is used instead. |
| Files read by hooks | To learn the settings' values, the hook opens ZCode's own config file **read-only** (see "How the settings reach the hook" below). With "Attach transcript" on, it also opens ZCode's session database **read-only** and queries only the current session (see "Attach the real conversation" above). |
| MCP servers | None |
| Other | `/advisor-mode:uninstall` deletes only files carrying this plugin's marker (`advisor-mode:managed`), in both `~/.zcode/agents/` and `~/.zcode/commands/`, after listing them for your confirmation. Uninstalling the plugin itself does not delete these files. |

The hooks fail open: any error in the script ends with exit code 0 and no output, so it cannot trap a session. The cost is that neither feature is absolute.

### How the settings reach the hook

A setting turned on in the settings page only takes effect once the hook process can read it. The hook tries two sources in order, and the one that answered is recorded in the `flagSource` field of the diagnostic log:

1. **A manual override file**: `flags.json` in the plugin data directory, such as `{"enforceFinalReview": true, "attachTranscript": false}`. Use it when you prefer not to use the settings page.
2. **ZCode's own config file**: this plugin's entry under `plugins.options` in `~/.zcode/cli/config.json`, which is where the settings page stores the switches.

On the ZCode version I tested, plugin settings are **not** passed to hooks: there is no environment variable, and hook arguments cannot reference setting values. So in practice the second source is the one that works. Two consequences:

- The hook opens ZCode's config file read-only. It never modifies it.
- If a future ZCode version changes that file's layout, both features silently stop working (back to "not enforced"). `flagSource` in the diagnostic log then shows `config-unreadable` or `no-entry-for-plugin`.

Turning on "Attach transcript" means you know and agree that: every consultation sends a limited excerpt of this conversation to the model provider of **whichever advisor actually answers, including the one it falls back to**; the excerpt may contain keys and personal information the best-effort redaction did not cover, and the executor's brief itself is not redacted; so do not turn it on for a conversation with sensitive material unless you accept that. Who receives it depends on the models you chose at setup.

## Troubleshooting

**After `/advisor-mode:advisor`, the executor says there is no `advisor` subagent**
Run `/advisor-mode:setup` first. If it still cannot be found right after setup, start a new session.

**The model chosen at setup fails when called**
When the model id is invalid, the plan is out of quota, or the call is rate limited, the executor reports the error. Run setup again and pick another model.

**Change the advisor model**
Run `/advisor-mode:setup` again. It overwrites the files it generated before.

**Edit the advisor's rules yourself**
Files carrying the `advisor-mode:managed` marker are yours to edit. Once you remove the marker, uninstall no longer deletes the file and setup no longer overwrites it.

**A setting is on, but the feature does not take effect**
Look at the newest `hook-debug.log` line with `event` `SessionStart` in the data directory: `enforce` and `attach` are the values the hook actually read, and `flagSource` says where it read them. If they are `false` while `flagSource` is not `zcode-config`, the hook could not find the settings you saved in ZCode's config file: please open an issue with that line attached. If there is no such line at all, the hook never ran: check that `node` is on PATH.

**"Enforce final review" is on, but a turn that edited files was not blocked**
Check in turn: is `node` on PATH; did this turn's prompt contain `/advisor` or `/advisor-mode:advisor`; were the changes made through Bash commands; has this turn already been blocked once. If none of these apply, the hooks behave differently on your ZCode version than in my tests: please open an issue with `hook-debug.log` from the data directory attached.

**"Attach transcript" is on, but the advisor seems not to have seen the conversation**
Look at the newest `hook-debug.log` line with `event` `PreToolUse` in the data directory. It records `dbSource` (which database was used), `attached`, and when `attached` is `false`, a `reason`: `no-session-id`, `db-unreadable`, `node-sqlite-unavailable`, `query-failed`, `no-items`, `already-attached` or `over-byte-budget`. With `attached: true` but the advisor not mentioning the conversation, either your ZCode version does not accept a hook rewriting a call's input or tracks its sessions in a different database/schema: please open an issue with `dbSource`, `schemaMigration` and the `counts` object from that line attached (they hold locations, a schema id and counts only, no content).

## Supported environment

Verified on Windows 10 with the ZCode desktop app (0.17.3) and Node 24. The advisor subagents need `node` on PATH; "Attach the real conversation" needs a Node that provides `node:sqlite`. macOS and Linux have not been tested.

The hooks fail open by design: if anything goes wrong — `node` missing, a settings file unreadable, an unexpected error — the plugin lets the session continue instead of blocking it. The cost is that neither feature is absolute: a broken hook means "not enforced", never "stuck".

## License

MIT, see [LICENSE](LICENSE).
