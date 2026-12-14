# Changelog

## 0.1.13 (2026-12-14)

- `release-check` now treats the advisor prompt template, all four short-command templates and both skills as **behaviour**, not docs, and flags behaviour files that exist only in the installed copy. Two tests cover the extra-file and missing-install cases.
- Corrected a claim I had made about session state: `/clear` forgets the mode, `/compact` keeps it — the hook only resets on `clear`. Documented in both READMEs and covered by a test.
- Tests: 50.

## 0.1.12 (2026-12-14)

- Added `scripts/release-check.mjs`: compares the copy ZCode actually runs with this repository and separates **behaviour** files (hook, hooks manifest, commands, manifest with the version field masked) from **docs**. A version-only difference is reported as "behaviour identical", not as a regression.
- Documented why a marketplace update may not be what ZCode runs until reinstalled, with the behaviour-vs-docs table, in both READMEs.
- Two tests cover the check: a docs-only difference must exit 0, a changed hook must exit 1, and the script must not hard-code machine paths. Tests: 47.

## 0.1.11 (2026-12-14)

- Review corrections to the new tables, each checked against the code:
  - "cannot be skipped" was wrong: the gate blocks the stop **once per turn**, Bash edits are invisible, and any hook error lets the turn end.
  - "one extra consultation per turn" was too strong: it applies only when a turn edited files and has not consulted since.
  - 16384 is the excerpt **body** budget plus a little wrapping, not a cap on the whole advisor request.
  - `flags.json` wins **as a whole** once valid; keys it omits count as `false` and nothing is merged from the config file. The how-to section now says so.
  - The fallback row now mentions naming an advisor and asking a second one on a real disagreement, as the command text allows.
  - The root README's "either spelling works" is now conditional on the short commands existing and not being shadowed.
- A test now asserts the two tables and the precedence rule stay in both READMEs. Tests: 45.

## 0.1.10 (2026-12-14)

- The settings comparison table's cost row no longer says "requests up to ~16KB": 16384 is the excerpt cap, so the wording now says the excerpt adds at most 16KB to that one call and is cut first when the 32KB output cap is tight.
- Added "How to change them": the settings page, a `flags.json` override in `~/.zcode/cli/plugins/data/advisor-mode@advisor-mode-plugins/`, and the `plugins.options` entry in `~/.zcode/cli/config.json`, with when each takes effect and what `flagSource` reports.

## 0.1.9 (2026-12-14)

- Documentation: both plugin READMEs gained "Features at a glance" and "the two settings, and how they differ" tables, so each feature's default and — more importantly — who enforces it (prompt only vs hook) is visible at a glance.
- Fixed a circular first-install instruction in three READMEs: they told a new user to run `/advisor-setup`, but the short commands are created by setup itself. First run now says `/advisor-mode:setup`; the short spelling is presented as the later form.
- The claim "both spellings always work" is now conditional: only after setup has run and no same-named file of your own shadows the short command.
- Release status is still "candidate": the clean-environment install chain has not been run.

## 0.1.8 (2026-12-14)

- Attribution: the READMEs now credit the **Advisor** feature of [MiniMax Code](https://github.com/MiniMax-AI/minimax-code) (MIT, Copyright 2026 MiniMax Code) and the hook-gate idea from advisor-mode-for-zcode (Apache-2.0) as proper acknowledgements, and state plainly that no code or prompts were copied. A `NOTICE` file records the same, and ships inside the plugin directory.
- The root README's install instructions now point at `/advisor-setup` (the short command), with the long spelling as the alternative.

## 0.1.7 (2026-12-14)

- Fixed a real gap found in review: the `PostToolUse` matcher listed `Agent` but not `Task`, while the hook script handles both. A consultation made through `Task` would not have counted, so the Stop gate could have blocked a turn that had in fact consulted. Both matchers now list both tools, and a new manifest-level test fails if a tool the script handles is missing from either matcher.
- Excerpt header now says the two counts apart, so "user messages" is not read as the same total as "entries included/omitted".
- Informed consent reworded: the excerpt goes to whichever advisor actually answers, including the fallback one; the executor's brief itself is not redacted.
- Both plugin READMEs now open with a short "release candidate, Windows/ZCode/Node versions, clean install chain not yet run" status line.
- Tests: 44.

## 0.1.6 (2026-12-14)

- Documentation only, from an advisor review: the short commands are copies that a plugin upgrade does not refresh (rerun setup after upgrading); a same-named unmanaged file wins and is never overwritten; and `/advisor-uninstall` must be run before removing the plugin, or its files are left behind.
- Release status is "candidate": verified in one real session on this machine, not yet in a clean environment across install → setup → restart → upgrade → uninstall.

## 0.1.5 (2026-12-14)

- Command detection hardened after a review pass: a token counts only when it starts with `/` (so `xadvisor` is not a command), trailing punctuation is ignored (`/advisor。` works), and a command typed at the end of a sentence still counts. A quoted command body inside a prompt no longer flips the mode by itself; the command the prompt actually starts or ends with decides.
- Tests: 42.

## 0.1.4 (2026-12-14)

- Fixed: running `/advisor` could turn advisor mode **off**. The expanded command body contains the sentence "the mode lasts until you run /advisor-off"; the old rule took the last marker found anywhere in the text, so that sentence won. Detection now reads the command name from the `Run custom command /<name>.` line only, or the first token of a raw command; prose that merely mentions another command no longer counts. A regression test covers the exact real-world body.
- Tests: 40.

## 0.1.3 (2026-12-14)

- Short commands: `/advisor-mode:setup` now also writes `/advisor`, `/advisor-off`, `/advisor-setup`, `/advisor-uninstall` as user-level commands in `~/.zcode/commands/`. ZCode always prefixes plugin commands with the plugin name and that cannot be changed inside a plugin, so these short names are plain user commands carrying the plugin's marker; uninstall removes them too.
- The hook recognises the short spellings as well (`/advisor`, `/advisor-off`), anchored so that `/advisor-off`, `/advisor-setup` and `/advisor-uninstall` are never read as `/advisor`.
- Tests: 39 (18 for the excerpt and markers, 21 for the gate).

## 0.1.2 (2026-12-13)

- "Attach transcript" now takes its excerpt from ZCode's own session database, opened read-only and queried for the current session only. ZCode's `transcript_path` turned out to hold a single line and to be empty before an advisor call, so it could not be used.
- All queries run in one read transaction, so the excerpt is taken from a consistent snapshot even while ZCode writes.
- The excerpt keeps the user's latest instruction and original task first, then earlier advisor replies and background notifications, then the newest assistant and tool steps; secret-shaped values are masked; the result is cut to fit the hook's stdout budget. Per-call outcomes, database source, schema version, stage and error code are recorded in `hook-debug.log` (names, counts and sizes only).
- Plugin settings are now read from `flags.json` or ZCode's own `config.json`; the environment-variable channel was removed because the ZCode program does not expose one to hooks.
- `marketplace.json` gained the `owner` field required by the official validator.
- Tests: 38 (17 for the excerpt, 21 for the gate), including a WAL test where another process holds a write transaction while the hook reads.

## 0.1.1 (2026-12-13)

- The hook now finds the two settings through `flags.json` or ZCode's own `config.json`, and records the source in `hook-debug.log` at every session start.

## 0.1.0 (2026-12-13)

- First release: advisor mode turned on per conversation, 1-3 advisors with priority fallback, setup/uninstall skills, the "enforce final review" stop gate, and the first (transcript-file based) attempt at attaching the conversation.
