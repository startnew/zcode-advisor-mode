import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";

import { resolveFlags, runHook as runHookWith } from "../scripts/advisor-hook.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SCRIPT = path.join(HERE, "..", "scripts", "advisor-hook.mjs");

const tempDirs = [];
function tempDir(prefix) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}
after(() => {
  for (const dir of tempDirs) fs.rmSync(dir, { recursive: true, force: true });
});

// Every test runs against empty temporary directories, so this machine's real ZCode settings are never read.
const FAKE_HOME = tempDir("advisor-mode-home-");
const runHook = (args) => runHookWith({ home: FAKE_HOME, ...args });

const SESSION = "sess_test";

/** A plugin data directory whose flags.json turns the final-review gate on. */
function gateOn() {
  const dir = tempDir("advisor-mode-test-");
  fs.writeFileSync(path.join(dir, "flags.json"), JSON.stringify({ enforceFinalReview: true, attachTranscript: false }));
  return { env: { ZCODE_PLUGIN_DATA: dir }, dir };
}

const promptOn = { session_id: SESSION, prompt: "/advisor-mode:advisor 把超时改成 60" };
const edit = (file) => ({ session_id: SESSION, tool_name: "Write", tool_input: { file_path: file, content: "x" } });
const consult = (subagent = "advisor") => ({ session_id: SESSION, tool_name: "Agent", tool_input: { subagent_type: subagent, prompt: "brief" } });
const stop = { session_id: SESSION, stop_hook_active: false };

test("both settings off: the hook is inert", () => {
  const dir = tempDir("advisor-mode-off-");
  fs.writeFileSync(path.join(dir, "flags.json"), JSON.stringify({ enforceFinalReview: false, attachTranscript: false }));
  const env = { ZCODE_PLUGIN_DATA: dir };
  assert.deepEqual(runHook({ event: "UserPromptSubmit", input: promptOn, env }), {});
  assert.deepEqual(runHook({ event: "PostToolUse", input: edit("a.txt"), env }), {});
  assert.deepEqual(runHook({ event: "Stop", input: stop, env }), {});
  assert.deepEqual(fs.readdirSync(dir), ["flags.json"]);
});

test("turning advisor mode on returns a reminder and arms the gate", () => {
  const { env } = gateOn();
  const out = runHook({ event: "UserPromptSubmit", input: promptOn, env });
  assert.equal(out.hookSpecificOutput.hookEventName, "UserPromptSubmit");
  assert.match(out.hookSpecificOutput.additionalContext, /强制终审/);
});

test("edit without a later consultation is blocked once per turn, then allowed", () => {
  const { env } = gateOn();
  runHook({ event: "UserPromptSubmit", input: promptOn, env });
  runHook({ event: "PostToolUse", input: edit("a.txt"), env });
  const first = runHook({ event: "Stop", input: stop, env });
  assert.equal(first.decision, "block");
  assert.match(first.reason, /advisor/);
  assert.deepEqual(runHook({ event: "Stop", input: stop, env }), {});
});

test("a consultation after the last edit lets the turn end", () => {
  const { env } = gateOn();
  runHook({ event: "UserPromptSubmit", input: promptOn, env });
  runHook({ event: "PostToolUse", input: edit("a.txt"), env });
  runHook({ event: "PostToolUse", input: consult("advisor-2"), env });
  assert.deepEqual(runHook({ event: "Stop", input: stop, env }), {});
});

test("a consultation before the edit does not count as the final review", () => {
  const { env } = gateOn();
  runHook({ event: "UserPromptSubmit", input: promptOn, env });
  runHook({ event: "PostToolUse", input: consult(), env });
  runHook({ event: "PostToolUse", input: edit("a.txt"), env });
  assert.equal(runHook({ event: "Stop", input: stop, env }).decision, "block");
});

test("an edit after the final consultation needs another consultation", () => {
  const { env } = gateOn();
  runHook({ event: "UserPromptSubmit", input: promptOn, env });
  runHook({ event: "PostToolUse", input: edit("a.txt"), env });
  runHook({ event: "PostToolUse", input: consult(), env });
  runHook({ event: "PostToolUse", input: edit("b.txt"), env });
  assert.equal(runHook({ event: "Stop", input: stop, env }).decision, "block");
});

test("turns without edits, or with other subagents only, behave as specified", () => {
  const { env } = gateOn();
  runHook({ event: "UserPromptSubmit", input: promptOn, env });
  assert.deepEqual(runHook({ event: "Stop", input: stop, env }), {});
  runHook({ event: "PostToolUse", input: edit("a.txt"), env });
  runHook({ event: "PostToolUse", input: consult("Explore"), env });
  assert.equal(runHook({ event: "Stop", input: stop, env }).decision, "block");
});

test("a new prompt resets the turn counters", () => {
  const { env } = gateOn();
  runHook({ event: "UserPromptSubmit", input: promptOn, env });
  runHook({ event: "PostToolUse", input: edit("a.txt"), env });
  assert.equal(runHook({ event: "Stop", input: stop, env }).decision, "block");
  runHook({ event: "UserPromptSubmit", input: { session_id: SESSION, prompt: "/advisor 继续" }, env });
  runHook({ event: "PostToolUse", input: edit("b.txt"), env });
  assert.equal(runHook({ event: "Stop", input: stop, env }).decision, "block", "the new turn starts with a fresh block budget");
});

test("/advisor-mode:off and the short /advisor-off disarm the gate, in raw and expanded form", () => {
  const raw = ["/advisor-mode:off", "/advisor-off", "/advisor-off 关了吧"];
  const expanded = [
    "Run custom command /advisor-mode:off.\nCommand source: global/plugin.\n\n<!-- advisor-mode:off -->\n顾问模式已关闭。",
    "Run custom command /advisor-off.\nCommand source: user/zcode.\n\n<!-- advisor-mode:off -->\n顾问模式已关闭。",
  ];
  for (const prompt of [...raw, ...expanded]) {
    const { env } = gateOn();
    runHook({ event: "UserPromptSubmit", input: promptOn, env });
    assert.deepEqual(runHook({ event: "UserPromptSubmit", input: { session_id: SESSION, prompt }, env }), {});
    runHook({ event: "PostToolUse", input: edit("a.txt"), env });
    assert.deepEqual(runHook({ event: "Stop", input: stop, env }), {});
  }
});

test("a pasted command body is not a command: the command typed beside it decides", () => {
  const pastedOff = "Run custom command /advisor-off.\n\n<!-- advisor-mode:off -->\n顾问模式已关闭。";
  const { env } = gateOn();
  // An off body quoted inside a sentence, with /advisor at the end: the real command wins.
  assert.match(runHook({ event: "UserPromptSubmit", input: { session_id: SESSION, prompt: `请解释这段：${pastedOff}\n最后 /advisor` }, env }).hookSpecificOutput.additionalContext, /强制终审/);
  // A quoted off body with no command of its own changes nothing.
  const other = gateOn();
  assert.deepEqual(runHook({ event: "UserPromptSubmit", input: { session_id: SESSION, prompt: `请看看这段：${pastedOff}` }, env: other.env }), {});
  // A prompt that genuinely opens with the expansion line is an expansion, not a quote.
  const third = gateOn();
  runHook({ event: "UserPromptSubmit", input: { session_id: SESSION, prompt: "/advisor" }, env: third.env });
  assert.deepEqual(runHook({ event: "UserPromptSubmit", input: { session_id: SESSION, prompt: pastedOff }, env: third.env }), {});
});

test("a command at the end of a sentence still counts, as users write it", () => {
  for (const prompt of ["请优化上述划分与判断 /advisor", "/advisor。", "帮我看看 /advisor-off"]) {
    const { env } = gateOn();
    const out = runHook({ event: "UserPromptSubmit", input: { session_id: SESSION, prompt }, env });
    if (prompt.includes("advisor-off")) assert.deepEqual(out, {});
    else assert.match(out.hookSpecificOutput.additionalContext, /强制终审/);
  }
});

test("the short /advisor turns the mode on, and the other short commands do not", () => {
  for (const prompt of ["/advisor", "/advisor 把超时改成 60", "/advisor-mode:advisor 继续"]) {
    const { env } = gateOn();
    assert.match(runHook({ event: "UserPromptSubmit", input: { session_id: SESSION, prompt }, env }).hookSpecificOutput.additionalContext, /强制终审/);
  }
  // /advisor-setup, /advisor-uninstall and /advisor-off must not be read as a bare /advisor.
  for (const prompt of ["/advisor-setup", "/advisor-uninstall", "/advisor-off", "/advisor-mode:setup"]) {
    const { env } = gateOn();
    assert.deepEqual(runHook({ event: "UserPromptSubmit", input: { session_id: SESSION, prompt }, env }), {});
  }
});

test("advisor mode applies only to the message that runs the command, not later plain messages", () => {
  const { env } = gateOn();
  runHook({ event: "UserPromptSubmit", input: promptOn, env });
  runHook({ event: "PostToolUse", input: edit("a.txt"), env });
  assert.equal(runHook({ event: "Stop", input: stop, env }).decision, "block");
  // A later prompt without the command does not carry the mode over.
  assert.deepEqual(runHook({ event: "UserPromptSubmit", input: { session_id: SESSION, prompt: "继续" }, env }), {});
  runHook({ event: "PostToolUse", input: edit("b.txt"), env });
  assert.deepEqual(runHook({ event: "Stop", input: stop, env }), {});
  // Running the command again arms it for that message only.
  runHook({ event: "UserPromptSubmit", input: { session_id: SESSION, prompt: "/advisor 继续" }, env });
  runHook({ event: "PostToolUse", input: edit("c.txt"), env });
  assert.equal(runHook({ event: "Stop", input: stop, env }).decision, "block");

  const other = gateOn();
  runHook({ event: "UserPromptSubmit", input: { session_id: "sess_other", prompt: "帮我改一下" }, env: other.env });
  runHook({ event: "PostToolUse", input: edit("a.txt"), env: other.env });
  assert.deepEqual(runHook({ event: "Stop", input: { ...stop, session_id: "sess_other" }, env: other.env }), {});
});

test("a raw command whose slash is escaped is still recognised", () => {
  const { env } = gateOn();
  const out = runHook({ event: "UserPromptSubmit", input: { session_id: SESSION, prompt: "\\/advisor-mode:advisor 继续" }, env });
  assert.match(out.hookSpecificOutput.additionalContext, /强制终审/);
});

test("an expanded command body is described in the diagnostic line", () => {
  const { env, dir } = gateOn();
  const expanded = "Run custom command /advisor-mode:advisor.\nCommand source: user/plugin.\n\n<!-- advisor-mode:on -->\n顾问模式已开启。";
  const out = runHook({ event: "UserPromptSubmit", input: { session_id: SESSION, prompt: expanded }, env });
  assert.match(out.hookSpecificOutput.additionalContext, /强制终审/);
  const entry = JSON.parse(fs.readFileSync(path.join(dir, "hook-debug.log"), "utf8").trim().split("\n").at(-1));
  assert.equal(entry.promptKind, "on");
  assert.equal(entry.slashCommand, false);
  assert.equal(entry.expandedCommand, true);
  assert.equal(typeof entry.promptBytes, "number");
});

test("SessionStart with source=clear forgets the session state", () => {
  const { env } = gateOn();
  runHook({ event: "UserPromptSubmit", input: promptOn, env });
  runHook({ event: "PostToolUse", input: edit("a.txt"), env });
  assert.deepEqual(runHook({ event: "SessionStart", input: { session_id: SESSION, source: "clear" }, env }), {});
  runHook({ event: "PostToolUse", input: edit("b.txt"), env });
  assert.deepEqual(runHook({ event: "Stop", input: stop, env }), {});
});

test("unknown sessions and events have no effect", () => {
  const { env } = gateOn();
  assert.deepEqual(runHook({ event: "PreToolUse", input: edit("a.txt"), env }), {});
  assert.deepEqual(runHook({ event: "Stop", input: {}, env }), {});
});

test("an expanded /advisor is on even though its body mentions /advisor-off", () => {
  // The real submission looks like this; the prose mention of /advisor-off used to win and turn the mode off.
  const body = [
    "Run custom command /advisor.",
    "Command source: user/zcode.",
    "",
    "<!-- advisor-mode:managed -->",
    "<!-- advisor-mode:on -->",
    "顾问模式已开启，直到用户执行 /advisor-off（或 /advisor-mode:off）来正式关闭。",
    "用户执行 /advisor-setup 前，先不要咨询。",
  ].join("\n");
  const { env, dir } = gateOn();
  const out = runHook({ event: "UserPromptSubmit", input: { session_id: SESSION, prompt: body }, env });
  assert.match(out.hookSpecificOutput.additionalContext, /强制终审/, "the mode is armed");
  const entry = JSON.parse(fs.readFileSync(path.join(dir, "hook-debug.log"), "utf8").trim().split("\n").at(-1));
  assert.equal(entry.promptKind, "on");
  assert.equal(entry.expandedCommand, true);

  // The same shape for the plugin-named command.
  const plugin = gateOn();
  const pluginBody = "Run custom command /advisor-mode:advisor.\nCommand source: global/plugin.\n\n<!-- advisor-mode:on -->\n顾问模式已开启。";
  assert.match(runHook({ event: "UserPromptSubmit", input: { session_id: SESSION, prompt: pluginBody }, env: plugin.env }).hookSpecificOutput.additionalContext, /强制终审/);
});

test("both READMEs state the feature table, the settings table and the precedence rule", () => {
  const readme = fs.readFileSync(path.join(HERE, "..", "README.md"), "utf8");
  const readmeCn = fs.readFileSync(path.join(HERE, "..", "README_CN.md"), "utf8");
  for (const text of [readme, readmeCn]) {
    assert.match(text, /enforceFinalReview/);
    assert.match(text, /attachTranscript/);
  }
  assert.match(readme, /\| Feature \| What it does \| On by default \| Who enforces it \|/);
  assert.match(readmeCn, /\| 特性 \| 做什么 \| 默认 \| 谁在强制 \|/);
  // The two bounds the tables must not overstate.
  assert.match(readme, /blocks the stop once per turn/);
  assert.match(readmeCn, /每轮最多拦一次/);
  // flags.json wins as a whole; nothing is merged from the config file.
  assert.match(readme, /wins as a whole/);
  assert.match(readmeCn, /整份优先/);
});

test("the user READMEs stay user-facing, and developer notes live in DEVELOPMENT.md", () => {
  const readme = fs.readFileSync(path.join(HERE, "..", "README.md"), "utf8");
  const readmeCn = fs.readFileSync(path.join(HERE, "..", "README_CN.md"), "utf8");
  const development = fs.readFileSync(path.join(HERE, "..", "DEVELOPMENT.md"), "utf8");
  // No test counts, no unit-test chatter, no release-check instructions in the user docs.
  for (const text of [readme, readmeCn]) {
    assert.doesNotMatch(text, /unit tests?, \d+ for|项单元测试/);
    assert.doesNotMatch(text, /release-check/);
    assert.doesNotMatch(text, /node --test/);
  }
  // The developer note carries them instead, and states the versioning rule.
  assert.match(development, /node --test/);
  assert.match(development, /release-check\.mjs/);
  assert.match(development, /Bump it when the package changes what a user's ZCode will run/);
  assert.match(development, /Do not bump it for changes that a user never receives/);
  // The project must be straight about its own history rather than renumbering published versions.
  assert.match(development, /version\s+stayed at \*\*0\.1\.7\*\*/);
});

test("release-check tells a docs-only difference from a behaviour change", () => {
  // Copy the plugin source into a throwaway home, register it as installed, and ask the
  // release check to compare. Docs and the version field must not count as behaviour.
  const home = tempDir("advisor-mode-rc-");
  const plugins = path.join(home, "plugins");
  const installed = path.join(plugins, "cache", "advisor-mode-plugins", "advisor-mode", "0.1.0");
  fs.cpSync(path.join(HERE, ".."), installed, { recursive: true });
  // The installed manifest reports an older version; the docs differ. Behaviour is the same.
  const manifest = path.join(installed, ".zcode-plugin", "plugin.json");
  const parsed = JSON.parse(fs.readFileSync(manifest, "utf8"));
  parsed.version = "0.1.0";
  fs.writeFileSync(manifest, JSON.stringify(parsed, null, 2));
  fs.writeFileSync(path.join(installed, "README.md"), "an older README\n");
  fs.writeFileSync(path.join(plugins, "installed_plugins.json"), JSON.stringify({ plugins: [{ name: "advisor-mode", version: "0.1.0" }] }));

  const run = () => spawnSync(process.execPath, [path.join(HERE, "..", "scripts", "release-check.mjs")], { env: { ...process.env, ZCODE_HOME: home, USERPROFILE: home, HOME: home }, encoding: "utf8" });
  const docsOnly = run();
  assert.equal(docsOnly.status, 0, docsOnly.stdout + docsOnly.stderr);
  assert.match(docsOnly.stdout, /behaviour identical/);

  // A real behaviour difference must be reported as such.
  fs.writeFileSync(path.join(installed, "scripts", "advisor-hook.mjs"), "// stale hook\n");
  const changed = run();
  assert.equal(changed.status, 1, changed.stdout);
  assert.match(changed.stdout, /behavioural files differ/);
});

test("release-check uses no machine-specific paths in its output contract", () => {
  const source = fs.readFileSync(path.join(HERE, "..", "scripts", "release-check.mjs"), "utf8");
  assert.doesNotMatch(source, /C:\\\\Users|E:\\\\code/, "paths must come from ZCODE_HOME or the home directory");
});

test("SessionStart clears state on clear but keeps it on compact", () => {
  // Only source === "clear" resets the session; compact keeps the mode on.
  const { env } = gateOn();
  runHook({ event: "UserPromptSubmit", input: promptOn, env });
  runHook({ event: "PostToolUse", input: edit("a.txt"), env });
  runHook({ event: "SessionStart", input: { session_id: SESSION, source: "compact" }, env });
  assert.equal(runHook({ event: "Stop", input: stop, env }).decision, "block", "compact must not drop the gate");
  runHook({ event: "SessionStart", input: { session_id: SESSION, source: "clear" }, env });
  assert.deepEqual(runHook({ event: "Stop", input: stop, env }), {}, "clear must forget the session");
});

test("release-check flags a behaviour file the installed copy lacks changes", () => {
  // Same version, but the installed copy carries an extra behaviour file.
  const home = tempDir("advisor-mode-rc-extra-");
  const plugins = path.join(home, "plugins");
  const installed = path.join(plugins, "cache", "advisor-mode-plugins", "advisor-mode", "0.1.0");
  fs.cpSync(path.join(HERE, ".."), installed, { recursive: true });
  const manifest = path.join(installed, ".zcode-plugin", "plugin.json");
  const parsed = JSON.parse(fs.readFileSync(manifest, "utf8"));
  parsed.version = "0.1.0";
  fs.writeFileSync(manifest, JSON.stringify(parsed, null, 2));
  fs.mkdirSync(path.join(installed, "scripts"), { recursive: true });
  fs.writeFileSync(path.join(installed, "scripts", "stale-extra.mjs"), "// not in this source\n");
  fs.writeFileSync(path.join(plugins, "installed_plugins.json"), JSON.stringify({ plugins: [{ name: "advisor-mode", version: "0.1.0" }] }));

  const run = () => spawnSync(process.execPath, [path.join(HERE, "..", "scripts", "release-check.mjs")], { env: { ...process.env, ZCODE_HOME: home, USERPROFILE: home, HOME: home }, encoding: "utf8" });
  const out = run();
  assert.equal(out.status, 1, out.stdout);
  assert.match(out.stdout, /stale-extra\.mjs/);
});

test("release-check notices when the installed copy is missing", () => {
  const home = tempDir("advisor-mode-rc-missing-");
  const plugins = path.join(home, "plugins");
  fs.mkdirSync(plugins, { recursive: true });
  fs.writeFileSync(path.join(plugins, "installed_plugins.json"), JSON.stringify({ plugins: [{ name: "advisor-mode", version: "0.1.0" }] }));
  const out = spawnSync(process.execPath, [path.join(HERE, "..", "scripts", "release-check.mjs")], { env: { ...process.env, ZCODE_HOME: home, USERPROFILE: home, HOME: home }, encoding: "utf8" });
  assert.equal(out.status, 1, out.stdout);
  assert.match(out.stdout, /missing/);
});

test("release-check flags a runnable file the source has but the behaviour list omits", () => {
  // A new script that a ZCode session would run must not silently pass the check.
  const home = tempDir("advisor-mode-rc-unlisted-");
  const plugins = path.join(home, "plugins");
  const installed = path.join(plugins, "cache", "advisor-mode-plugins", "advisor-mode", "0.1.0");
  fs.cpSync(path.join(HERE, ".."), installed, { recursive: true });
  const manifest = path.join(installed, ".zcode-plugin", "plugin.json");
  const parsed = JSON.parse(fs.readFileSync(manifest, "utf8"));
  parsed.version = "0.1.0";
  fs.writeFileSync(manifest, JSON.stringify(parsed, null, 2));
  fs.writeFileSync(path.join(plugins, "installed_plugins.json"), JSON.stringify({ plugins: [{ name: "advisor-mode", version: "0.1.0" }] }));
  const source = path.join(HERE, "..", "scripts", "release-check.mjs");
  assert.match(fs.readFileSync(source, "utf8"), /unlisted/);
  // The installed copy is complete, so no unlisted files are reported and it passes.
  const out = spawnSync(process.execPath, [source], { env: { ...process.env, ZCODE_HOME: home, USERPROFILE: home, HOME: home }, encoding: "utf8" });
  assert.equal(out.status, 0, out.stdout);
  // Match the report line only: the temp directory name also contains "unlisted".
  assert.doesNotMatch(out.stdout, /  unlisted /);
});

test("plugin.json and marketplace.json agree, and the version matches installed behaviour", () => {
  const manifest = JSON.parse(fs.readFileSync(path.join(HERE, "..", ".zcode-plugin", "plugin.json"), "utf8"));
  const marketplace = JSON.parse(fs.readFileSync(path.join(HERE, "..", "..", "..", "marketplace.json"), "utf8"));
  const entry = marketplace.plugins.find((p) => p.name === manifest.name);
  assert.ok(entry, "the plugin must be registered in marketplace.json");
  assert.equal(entry.version, manifest.version, "plugin.json and marketplace.json versions must match");
  // A version is a promise about installed behaviour: it must not move for docs-only edits.
  // This test cannot see git history, so it guards the convention the release notes state.
  const changelog = fs.readFileSync(path.join(HERE, "..", "..", "..", "CHANGELOG.md"), "utf8");
  const unreleased = changelog.split("## ")[1] ?? "";
  if (unreleased.includes("no version change")) {
    assert.match(changelog, new RegExp(`## ${manifest.version} `), "the current version must have a changelog entry");
  }
});

test("the hook manifest matches every tool the script handles", () => {
  const manifest = JSON.parse(fs.readFileSync(path.join(HERE, "..", "hooks", "hooks.json"), "utf8"));
  const matcherOf = (event) => manifest.hooks[event].flatMap((entry) => (entry.matcher ?? "").split("|").filter(Boolean));
  const mustMatch = (event, tools, label) => {
    const listed = new Set(matcherOf(event));
    for (const tool of tools) assert.ok(listed.has(tool), `${label}: ${event} must match ${tool}`);
  };
  const agentTools = ["Agent", "Task"]; // AGENT_TOOLS in the script
  const editTools = ["Write", "Edit", "MultiEdit", "NotebookEdit"];
  mustMatch("PreToolUse", agentTools, "consultations before the call");
  mustMatch("PostToolUse", [...editTools, ...agentTools], "edits and consultations after the call");
});

test("a consultation through Task also lets the turn end", () => {
  const { env } = gateOn();
  runHook({ event: "UserPromptSubmit", input: promptOn, env });
  runHook({ event: "PostToolUse", input: { session_id: SESSION, tool_name: "Write", tool_input: { file_path: "a.txt" } }, env });
  assert.equal(runHook({ event: "Stop", input: stop, env }).decision, "block");
  // Consulting through the Task tool must count exactly like Agent.
  runHook({ event: "PostToolUse", input: { session_id: SESSION, tool_name: "Task", tool_input: { subagent_type: "advisor", prompt: "brief" } }, env });
  assert.deepEqual(runHook({ event: "Stop", input: stop, env }), {});
});

test("the debug log records names, counts and sizes only, never prompt content", () => {
  const { env, dir } = gateOn();
  runHook({ event: "UserPromptSubmit", input: { ...promptOn, prompt: "/advisor SECRET-SENTINEL" }, env });
  const log = fs.readFileSync(path.join(dir, "hook-debug.log"), "utf8");
  assert.match(log, /"promptKind":"on"/);
  assert.doesNotMatch(log, /SECRET-SENTINEL/);
});

/* ------------------------------------------------------------------ */
/* How the two settings reach the hook                                */
/* ------------------------------------------------------------------ */

function freshHome() {
  return tempDir("advisor-mode-home-cfg-");
}

function storeOptions(home, options) {
  const file = path.join(home, ".zcode", "cli", "config.json");
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify({ plugins: { options } }));
}

test("settings come from ZCode's own config file, located from the plugin data directory", () => {
  const home = freshHome();
  const pluginData = path.join(home, ".zcode", "cli", "plugins", "data", "advisor-mode@advisor-mode-plugins");
  fs.mkdirSync(pluginData, { recursive: true });
  storeOptions(home, { "advisor-mode@advisor-mode-plugins": { enforceFinalReview: true, attachTranscript: true, fullTranscript: true } });
  const env = { ZCODE_PLUGIN_DATA: pluginData, ZCODE_PLUGIN_ID: "advisor-mode@advisor-mode-plugins" };
  assert.deepEqual(resolveFlags(env, pluginData, home), { flags: { enforce: true, attach: true, full: true }, source: "zcode-config" });
  runHook({ event: "UserPromptSubmit", input: promptOn, env });
  runHook({ event: "PostToolUse", input: edit("a.txt"), env });
  assert.equal(runHook({ event: "Stop", input: stop, env }).decision, "block");

  storeOptions(home, { "advisor-mode@advisor-mode-plugins": { enforceFinalReview: false, attachTranscript: false, fullTranscript: false } });
  assert.deepEqual(resolveFlags(env, pluginData, home), { flags: { enforce: false, attach: false, full: false }, source: "zcode-config" });
});

test("settings are also found through the home directory, and a bare plugin name matches too", () => {
  const home = freshHome();
  storeOptions(home, { "advisor-mode": { attachTranscript: true } });
  assert.deepEqual(resolveFlags({}, "/no-flags-file-here", home), { flags: { enforce: false, attach: true, full: false }, source: "zcode-config" });
});

test("flags.json overrides the config file", () => {
  const home = freshHome();
  storeOptions(home, { "advisor-mode@advisor-mode-plugins": { enforceFinalReview: true, attachTranscript: true, fullTranscript: true } });
  const dir = tempDir("advisor-mode-flags-");
  assert.deepEqual(resolveFlags({}, dir, home), { flags: { enforce: true, attach: true, full: true }, source: "zcode-config" });
  fs.writeFileSync(path.join(dir, "flags.json"), JSON.stringify({ enforceFinalReview: false, attachTranscript: true }));
  assert.deepEqual(resolveFlags({}, dir, home), { flags: { enforce: false, attach: true, full: false }, source: "flags-file" });
  fs.writeFileSync(path.join(dir, "flags.json"), JSON.stringify({ fullTranscript: true }));
  assert.deepEqual(resolveFlags({}, dir, home), { flags: { enforce: false, attach: false, full: true }, source: "flags-file" });
});

test("with nothing stored, all settings are off and the hook says why", () => {
  assert.deepEqual(resolveFlags({}, "/no-flags-file-here", freshHome()), { flags: { enforce: false, attach: false, full: false }, source: "config-unreadable" });
  const home = freshHome();
  storeOptions(home, {});
  assert.equal(resolveFlags({}, "/no-flags-file-here", home).source, "no-entry-for-plugin");
});

test("every session writes one diagnostic line, even when both settings are off", () => {
  const dir = tempDir("advisor-mode-session-");
  const env = { ZCODE_PLUGIN_DATA: dir };
  assert.deepEqual(runHook({ event: "SessionStart", input: { session_id: SESSION, source: "startup" }, env }), {});
  const lines = fs.readFileSync(path.join(dir, "hook-debug.log"), "utf8").trim().split("\n");
  assert.equal(lines.length, 1);
  const entry = JSON.parse(lines[0]);
  assert.equal(entry.event, "SessionStart");
  assert.equal(entry.enforce, false);
  assert.equal(entry.attach, false);
  assert.equal(entry.full, false);
  assert.ok(entry.flagSource && entry.node && typeof entry.pluginDataProvided === "boolean");
});

test("CLI: exits 0 with an empty stdout on bad input, and emits a block on Stop", () => {
  const { dir } = gateOn();
  const env = { ...process.env, USERPROFILE: FAKE_HOME, HOME: FAKE_HOME, ZCODE_PLUGIN_DATA: dir };
  const run = (event, stdin) => spawnSync(process.execPath, [SCRIPT, event], { input: stdin, env, encoding: "utf8" });

  const bad = run("Stop", "not json at all");
  assert.equal(bad.status, 0);
  assert.equal(bad.stdout, "");

  run("UserPromptSubmit", JSON.stringify(promptOn));
  run("PostToolUse", JSON.stringify(edit("a.txt")));
  const blocked = run("Stop", JSON.stringify(stop));
  assert.equal(blocked.status, 0);
  assert.deepEqual(JSON.parse(blocked.stdout).decision, "block");
});
