# Changelog

## 0.2.1 (2026-12-16)

- Optional **fullTranscript** setting (experimental, off by default): when the executor calls
  an advisor, the hook appends a short read-only helper command and instructions to that
  call's prompt. Using Bash, the advisor can page through the complete current-session record
  — all user/assistant text, every tool call's input and output, and background notifications
  — through the new read-only `scripts/read-transcript.mjs` helper. The helper reads the ZCode
  session database read-only, writes nothing, applies the same best-effort redaction, and
  prints the exact next-page command. The hook output cap still applies (only the small
  instruction is appended); if it does not fit or the database is unreadable, the call goes
  through with the brief alone. Independent of `attachTranscript`.
- Conflict handling is now explicit: replies can carry `与顾问有分歧` or `顾问不可用（原因）`
  in addition to `顾问无异议` / `顾问建议`; when the executor's firsthand evidence contradicts
  a specific piece of advice it states the conflict, the evidence and its action, and only
  re-consults with new evidence when the disagreement affects correctness. The advisor prompt
  now withdraws or corrects earlier advice when new evidence overturns it.
- Adapted from the behavior of Claude Code's advisor tool (behavior reference only; no Claude
  Code code or prompt text copied). Upgrade note: plugin upgrades do not refresh the copies
  under `~/.zcode/agents/` or `~/.zcode/commands/`; rerun `/advisor-setup` (or
  `/advisor-mode:setup`) after upgrading to refresh the advisor template and short commands.
- Tests: 61.

## 0.2.0 (2026-12-15)

First behaviour change since 0.1.7 (version numbers 0.1.8 through 0.1.13 were assigned to
documentation and tooling changes and withdrawn; those corrections are included here).

- **Advisor mode is now per message.** `/advisor` and `/advisor-mode:advisor` apply only to
  the user message that contains the command; put the command and the task in the same
  message. The next message without the command does not consult advisors, does not carry
  the reply prefix, and is not gated by "enforce final review". The hook reads the mode from
  the current prompt only instead of carrying it across the conversation.
- The advisor prompt now checks whether the executor went beyond the user's request
  (unrequested abstractions, dependencies, files or process) and points out such items with
  evidence, without treating them as requirements. Inspired by ponytail's minimalism idea
  (idea credit only; no prompt text copied).
- Upgrade note: plugin upgrades do not refresh the copies under `~/.zcode/agents/` or
  `~/.zcode/commands/`. After upgrading, rerun `/advisor-setup` (or `/advisor-mode:setup`)
  and confirm the overwrite to get the updated advisor template and the updated short
  command text.
- Documentation, tests and tooling corrections included in this release:
  - `scripts/release-check.mjs` compares the copy ZCode runs with this source and separates
    **behaviour** files (hook, hooks manifest, commands, templates, skills, manifest with the
    version field masked) from docs. It now also flags runnable files this source has but the
    behaviour list omits.
  - Feature and settings tables in both READMEs: each feature's default, and whether a prompt
    or a hook enforces it; plus a side-by-side table of the two settings.
  - Corrected wording: the gate blocks a stop **once per turn**, 16384 bytes is the excerpt
    **body** budget, and `flags.json` wins **as a whole**.
  - Fixed a circular first-install instruction: the first run must use `/advisor-mode:setup`,
    because setup is what creates the short commands.
  - Documented that the hook resets its per-session state on `/clear` and keeps it on `/compact`.
  - Developer notes moved out of the user READMEs into `DEVELOPMENT.md`; the READMEs now say
    which environment was tested, and that a failing hook lets the session continue.
  - Both READMEs now include screenshots under `docs/images/`: choosing advisor models at setup,
    the setup confirmation table, and an advisor running in its panel with the brief.
  - Both plugin READMEs and `DEVELOPMENT.md` now record that the clean-environment install chain
    (install → setup → restart → upgrade → uninstall) has been run; macOS and Linux remain untested.
- Tests: 53.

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
