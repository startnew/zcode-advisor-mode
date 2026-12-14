# Development notes

Developer-facing material for Advisor Mode. The user-facing docs are
[README.md](README.md) (English) and [README_CN.md](README_CN.md) (中文).

## Layout

```
plugins/advisor-mode/
  .zcode-plugin/plugin.json         manifest, including the two settings
  commands/                         advisor / off / setup / uninstall
  skills/                           setup and uninstall procedures
  templates/advisor.md              advisor subagent template (placeholders filled by setup)
  templates/short-commands/         the four short user-level commands written by setup
  hooks/hooks.json                  the 5 hooks shared by both features
  scripts/advisor-hook.mjs          the hook script (excerpt parsing, budgeting, redaction)
  scripts/release-check.mjs         compares the copy ZCode runs with this source
  tests/*.test.mjs                  unit tests (node --test)
```

The plugin contains no absolute paths and no account-specific model ids.

## Versioning

The version in `plugin.json` and `marketplace.json` must always match. Bump it **only** when the
installed content changes — that is, when a file a user's ZCode actually runs changes: the hook
script, `hooks.json`, a command, a template, a skill, or the manifest.

Do **not** bump the version for changes limited to `README.md`, `README_CN.md`, `LICENSE`, `NOTICE`,
`CHANGELOG.md`, tests, `docs/`, or `scripts/release-check.mjs`. Those are not installed behaviour, and
a version bump would make every user download a "new version" that behaves exactly like the old one.

## What has been verified

- The user-directory advisor subagent mechanism (model binding, reasoning level, and a full consultation on a real task) has been verified with the ZCode desktop app on Windows 10.
- The plugin installs from a local-directory marketplace; after install its skills are available and the advisor files load in new sessions.
- **ZCode does trigger the hooks**: ZCode's own log records one run of this plugin's hook for a subagent call.
- **Plugin settings do not reach hooks**: verified on the current ZCode version, which is why the hook reads ZCode's own config file instead. This is based on the ZCode program's actual behaviour, not on its documentation. Verified end-to-end afterwards: the installed plugin's own log shows `flagSource: zcode-config` and both settings read as `true`.
- **Both hook features have taken effect inside real ZCode sessions** (Windows 10, desktop app, ZCode 0.17.3, Node 24):
  - `/advisor` and `/advisor-mode:advisor` were both run for real. ZCode submits the **expanded** command body: the log shows `promptKind:"on"`, `expandedCommand:true`, and the session state file turns `"on":true`.
  - An advisor call was rewritten: the log shows `briefBytes:6323` followed by `attached:true, attachmentBytes:12820, included:183`, and the advisor's actual model request contains the `advisor-mode:transcript-attached v1` marker followed by the excerpt header `（用户消息共 266 条；本次收录 183 条，省略 122 条）`. A rewriting hook does **not** need to return `permissionDecision`; the ZCode program applies `updatedInput` on its own, and the call went through without a prompt.
  - The Stop gate blocked a turn that edited a file without consulting (`"result":"block"`, state `blocks:1`), and **let the next turn end** once an advisor had been consulted (`"result":"pass"`, `lastConsultSeq > lastEditSeq`).
  - A regression fixed in 0.1.4: the expanded body of the on-command contains the sentence "until you run /advisor-off", which an earlier version read as an off-command. Detection now reads the command name only.
- **Unit tests**: run `node --test plugins/advisor-mode/tests/*.test.mjs`. They use simulated input and simulated session databases created inside the tests, including one where another process holds a write transaction while the hook reads. The hook's own read-only query takes about 1 ms, or about 0.2 s on a 9600-row session.
- **A read-only query of the real session database works**: on this machine's database, the excerpt builder read the current session (9 and 243 user messages in two sessions) and produced 14.7–16.9KB briefs within the byte budget, without touching other sessions and without blocking ZCode's writes.
- **Not yet verified**: a clean-environment install chain (install → setup → restart → upgrade → uninstall) on another machine or fresh user directory; macOS and Linux. Treat the current release as a release candidate until that chain is run.
- Plugin-bundled subagents **are** loaded by the current client, but only after a turn boundary or a new session: a plugin that declares `agents` does not see them in the session where it was installed. Because of that delay, the plugin still does not rely on them and has setup write the advisors to the user directory instead.

## Checking what is actually installed

A marketplace update does not always reach the installed copy immediately: the copy ZCode runs
stays at the old version until it is reinstalled. To tell a real behaviour change from a docs-only
change, run:

```
node plugins/advisor-mode/scripts/release-check.mjs
```

It compares the copy ZCode runs with this repository and separates **behaviour** files (hook, hooks
manifest, commands, templates, skills, manifest with the version field masked) from **docs**. A
version-only or docs-only difference is reported as "behaviour identical", not as a regression.
Exit code 0 means the files that run are the same; 1 means a behaviour file differs, the installed
copy is missing, or the installed copy carries a behaviour file this source lacks.
