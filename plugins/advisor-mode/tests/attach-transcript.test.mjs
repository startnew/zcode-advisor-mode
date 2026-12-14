import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";

import { extractItems, readSessionRows, redactSecrets, runHook as runHookWith, sessionDbFile } from "../scripts/advisor-hook.mjs";

const require = createRequire(import.meta.url);
const HERE = path.dirname(fileURLToPath(import.meta.url));
const SCRIPT = path.join(HERE, "..", "scripts", "advisor-hook.mjs");

// Every test runs against an empty fake home directory, so the real ZCode settings and database on this machine are never read.
const tempDirs = [];
function tempDir(prefix) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}
const FAKE_HOME = tempDir("advisor-mode-home-");
const runHook = (args) => runHookWith({ home: FAKE_HOME, ...args });
after(() => {
  for (const dir of tempDirs) fs.rmSync(dir, { recursive: true, force: true });
});

const SESSION = "sess_attach";
const OTHER = "sess_other";

let sqlite = null;
try {
  sqlite = require("node:sqlite");
} catch {}
const needsSqlite = { skip: sqlite ? false : "node:sqlite is not available in this Node" };

/** A small database with the tables and column names ZCode's session database has. */
function writeRows(rows, { journalMode } = {}) {
  const file = path.join(tempDir("advisor-mode-db-"), "zcode.sqlite");
  const db = new sqlite.DatabaseSync(file);
  // Everything in one transaction: where disk syncing is slow, every commit on its own can cost half a second.
  if (journalMode) db.exec(`pragma journal_mode=${journalMode}`);
  db.exec("begin");
  db.exec(
    "create table schema_migration (id text primary key, checksum text, app_version text, time_applied integer);" +
      "create table message (id text primary key, session_id text not null, time_created integer not null, time_updated integer not null, data text not null, sequence integer);" +
      "create table part (id text primary key, message_id text not null, session_id text not null, time_created integer not null, time_updated integer not null, data text not null, sequence integer);",
  );
  db.prepare("insert into schema_migration (id) values ('0001_test')").run();
  const message = db.prepare("insert into message (id, session_id, time_created, time_updated, data, sequence) values (?, ?, ?, ?, ?, ?)");
  const part = db.prepare("insert into part (id, message_id, session_id, time_created, time_updated, data, sequence) values (?, ?, ?, ?, ?, ?, ?)");
  let seq = 0;
  let n = 0;
  for (const row of rows) {
    const sessionId = row.session ?? SESSION;
    const messageId = `m${++n}`;
    message.run(messageId, sessionId, seq, seq, JSON.stringify({ role: row.role, ...(row.synthetic ? { synthetic: true } : {}) }), seq++);
    for (const data of row.parts) {
      part.run(`p${++n}`, messageId, sessionId, seq, seq, JSON.stringify(data), seq++);
    }
  }
  db.exec("commit");
  db.close();
  return file;
}

const CONVERSATION = [
  { role: "user", parts: [{ type: "text", text: "把超时改成 60，别的都不要动" }] },
  { role: "assistant", parts: [{ type: "step-start" }, { type: "reasoning", text: "REASONING-TEXT" }, { type: "text", text: "我先读文件" }] },
  { role: "assistant", parts: [{ type: "tool", tool: "Read", callID: "c1", state: { status: "completed", title: "Read", input: { file_path: "a.py" }, output: "def f(): pass" } }] },
  { role: "user", synthetic: true, parts: [{ type: "text", text: "<system-reminder>SYNTHETIC-NOISE</system-reminder>" }] },
  { role: "user", synthetic: true, parts: [{ type: "text", text: "<task-notification>\n<task-id>agent_x</task-id>\nadvisor replied: NOTIFICATION-TEXT\n</task-notification>" }] },
  { role: "assistant", parts: [{ type: "tool", tool: "Agent", callID: "c2", state: { status: "completed", title: "Agent", input: { subagent_type: "advisor", prompt: "PREVIOUS-BRIEF" }, output: "Async agent launched successfully" } }] },
  { role: "assistant", parts: [{ type: "tool", tool: "Bash", callID: "c3", state: { input: { command: "ls" }, output: "a.py" } }] },
  { role: "user", parts: [{ type: "text", text: "补充：顺便把日志也改一下" }] },
];

const advisorCall = (prompt, sessionId = SESSION, subagent = "advisor") => ({
  session_id: sessionId,
  tool_name: "Agent",
  tool_input: { description: "顾问复核", prompt, subagent_type: subagent },
});

function pluginEnv(dbFile, flags) {
  const dir = tempDir("advisor-mode-env-");
  fs.writeFileSync(path.join(dir, "flags.json"), JSON.stringify(flags));
  return { ZCODE_PLUGIN_DATA: dir, ZCODE_SESSION_DB_PATH: dbFile };
}

const attachEnv = (dbFile) => pluginEnv(dbFile, { enforceFinalReview: false, attachTranscript: true });

const attachPrompt = (dbFile, prompt = "简报正文") =>
  runHook({ event: "PreToolUse", input: advisorCall(prompt), env: attachEnv(dbFile) }).hookSpecificOutput?.updatedInput?.prompt;

test("attach only: the final-review gate stays inert and no reminder is injected", () => {
  const env = pluginEnv("/no-database-here.sqlite", { enforceFinalReview: false, attachTranscript: true });
  assert.deepEqual(runHook({ event: "UserPromptSubmit", input: { session_id: SESSION, prompt: "/advisor-mode:advisor 开始" }, env }), {});
  runHook({ event: "PostToolUse", input: { session_id: SESSION, tool_name: "Write", tool_input: { file_path: "a.txt" } }, env });
  assert.deepEqual(runHook({ event: "Stop", input: { session_id: SESSION }, env }), {});
});

test("enforce only: advisor calls pass through untouched", needsSqlite, () => {
  const env = pluginEnv(writeRows(CONVERSATION), { enforceFinalReview: true, attachTranscript: false });
  assert.deepEqual(runHook({ event: "PreToolUse", input: advisorCall("简报"), env }), {});
});

test("readSessionRows reads the current session's user messages, notifications and recent rows, and nothing else", needsSqlite, () => {
  const file = writeRows([...CONVERSATION, { session: OTHER, role: "user", parts: [{ type: "text", text: "OTHER-SESSION-TEXT" }] }]);
  const session = readSessionRows(SESSION, file, 3);
  assert.equal(session.ok, true);
  assert.equal(session.userMessages, 2);
  assert.equal(session.notifications, 1);
  assert.equal(session.recentRows, 3);
  assert.equal(session.migration, "0001_test");
  const texts = session.rows.map((row) => row.text ?? "").join("\n");
  assert.match(texts, /别的都不要动/);
  assert.match(texts, /NOTIFICATION-TEXT/);
  assert.doesNotMatch(texts, /OTHER-SESSION-TEXT|SYNTHETIC-NOISE/);
});

test("readSessionRows explains every failure instead of throwing", needsSqlite, () => {
  assert.deepEqual(readSessionRows("", "/no-database-here.sqlite"), { ok: false, reason: "no-session-id" });
  assert.deepEqual(readSessionRows(SESSION, "/no-database-here.sqlite"), { ok: false, reason: "db-unreadable" });
  // The failing stage and SQLite's own error code are reported, without any query text.
  const failed = readSessionRows(SESSION, emptyDatabase());
  assert.equal(failed.ok, false);
  assert.equal(failed.reason, "query-failed");
  assert.equal(failed.stage, "schema_migration");
  assert.equal(failed.errorCode, "ERR_SQLITE_ERROR");
});

test("an advisor call gets the user's words, the earlier advisor reply and recent tool lines, but no reasoning", needsSqlite, () => {
  const prompt = attachPrompt(writeRows(CONVERSATION));
  assert.ok(prompt.startsWith("简报正文\n\n<!-- advisor-mode:transcript-attached v1 -->"));
  assert.match(prompt, /把超时改成 60，别的都不要动/);
  assert.match(prompt, /补充：顺便把日志也改一下/);
  assert.match(prompt, /NOTIFICATION-TEXT/);
  assert.match(prompt, /工具调用 Read/);
  assert.doesNotMatch(prompt, /REASONING-TEXT|PREVIOUS-BRIEF|SYNTHETIC-NOISE/);
  assert.match(prompt, /用户消息共 2 条/);
  // Two different counts, said separately: user messages vs entries of all kinds.
  assert.match(prompt, /摘录含各类条目共 \d+ 条，本次收录 \d+ 条，省略 \d+ 条/);
});

test("updatedInput carries the other input fields through unchanged", needsSqlite, () => {
  const input = advisorCall("简报正文", SESSION, "advisor-3");
  const out = runHook({ event: "PreToolUse", input, env: attachEnv(writeRows(CONVERSATION)) });
  const updated = out.hookSpecificOutput.updatedInput;
  assert.equal(out.hookSpecificOutput.hookEventName, "PreToolUse");
  assert.equal(updated.description, "顾问复核");
  assert.equal(updated.subagent_type, "advisor-3");
  assert.equal(input.tool_input.prompt, "简报正文", "the original input object is not mutated");
});

test("calls to other subagents, and calls whose brief already carries an excerpt, are left alone", needsSqlite, () => {
  const env = attachEnv(writeRows(CONVERSATION));
  assert.deepEqual(runHook({ event: "PreToolUse", input: advisorCall("简报", SESSION, "Explore"), env }), {});
  assert.deepEqual(runHook({ event: "PreToolUse", input: advisorCall("简报 <!-- advisor-mode:transcript-attached v1 -->"), env }), {});
});

test("without a session id, a usable database or any readable row, the call goes through unchanged", needsSqlite, () => {
  const env = attachEnv(writeRows(CONVERSATION));
  // A default parameter would turn an explicit undefined back into a session id, so the key is removed after the fact.
  assert.deepEqual(runHook({ event: "PreToolUse", input: { ...advisorCall("简报"), session_id: undefined }, env }), {});
  assert.deepEqual(runHook({ event: "PreToolUse", input: advisorCall("简报"), env: attachEnv("/no-database-here.sqlite") }), {});
  assert.deepEqual(runHook({ event: "PreToolUse", input: advisorCall("简报"), env: attachEnv(emptyDatabase()) }), {});
});

function emptyDatabase() {
  const file = path.join(tempDir("advisor-mode-empty-"), "empty.sqlite");
  new sqlite.DatabaseSync(file).close();
  return file;
}

test("a crowded session keeps the original task and the latest corrections, and stays within the byte budget", needsSqlite, () => {
  const rows = [{ role: "user", parts: [{ type: "text", text: `FIRST-TASK ${"测".repeat(2500)}` }] }];
  for (let i = 1; i <= 80; i++) rows.push({ role: "user", parts: [{ type: "text", text: `correction-${i} ${"测".repeat(500)}` }] });
  const out = runHook({ event: "PreToolUse", input: advisorCall("简".repeat(2000)), env: attachEnv(writeRows(rows)) });
  assert.ok(Buffer.byteLength(JSON.stringify(out), "utf8") <= 30000, "output fits the hook stdout budget");
  const prompt = out.hookSpecificOutput.updatedInput.prompt;
  assert.match(prompt, /FIRST-TASK/, "the original task survives");
  assert.match(prompt, /correction-80/, "the latest correction survives");
  assert.doesNotMatch(prompt, /correction-1 /, "older corrections give way to newer ones");
  assert.match(prompt, /省略 \d+ 条/);
});

test("among the recent steps, the newest tool calls are the ones kept", needsSqlite, () => {
  const rows = [{ role: "user", parts: [{ type: "text", text: "照这个顺序跑一遍" }] }];
  for (let i = 0; i < 50; i++) rows.push({ role: "assistant", parts: [{ type: "tool", tool: "Bash", state: { input: { command: `cmd-${i}` }, output: "x".repeat(900) } }] });
  const out = runHook({ event: "PreToolUse", input: advisorCall("简报"), env: attachEnv(writeRows(rows)) });
  const prompt = out.hookSpecificOutput.updatedInput.prompt;
  assert.match(prompt, /cmd-49/, "the most recent tool call is kept");
  assert.doesNotMatch(prompt, /cmd-0[^0-9]/, "the oldest tool call is dropped");
  const tools = (prompt.match(/工具调用 Bash/g) || []).length;
  assert.ok(tools <= 12, `at most a dozen tool lines, got ${tools}`);
});

test("a synchronous advisor reply is used as advice; a bare launch acknowledgement is not", needsSqlite, () => {
  const rows = [
    { role: "user", parts: [{ type: "text", text: "把超时改成 60" }] },
    { role: "assistant", parts: [{ type: "tool", tool: "Agent", state: { title: "Agent", input: { subagent_type: "advisor", prompt: "旧简报" }, output: "ADVICE-TEXT: 先在测试里断言超时值。" } }] },
    { role: "assistant", parts: [{ type: "tool", tool: "Agent", state: { title: "Agent", input: { subagent_type: "advisor-2", prompt: "另一份简报" }, output: "Async agent launched successfully. agentId: x" } }] },
  ];
  const out = runHook({ event: "PreToolUse", input: advisorCall("新的简报"), env: attachEnv(writeRows(rows)) });
  const prompt = out.hookSpecificOutput.updatedInput.prompt;
  assert.match(prompt, /ADVICE-TEXT: 先在测试里断言超时值/);
  assert.doesNotMatch(prompt, /Async agent launched successfully|另一份简报/, "a launch acknowledgement is not an advisor reply");
});

test("reading does not block, and sees only committed data, while another process holds a WAL write", needsSqlite, async () => {
  const file = writeRows(CONVERSATION, { journalMode: "wal" });
  const writerScript = `
    const { DatabaseSync } = require("node:sqlite");
    const db = new DatabaseSync(process.argv[1]);
    db.exec("begin immediate");
    db.exec("insert into part (id, message_id, session_id, time_created, time_updated, data) values ('w1', 'm1', '${SESSION}', 9999, 9999, '{\\"type\\":\\"text\\",\\"text\\":\\"UNCOMMITTED-ROW\\"}')");
    console.log("open");
    setTimeout(() => { db.exec("rollback"); db.close(); }, 2500);
  `;
  const writer = spawn(process.execPath, ["-e", writerScript, file], { stdio: ["ignore", "pipe", "ignore"] });
  await new Promise((resolve) => writer.stdout.once("data", resolve));

  const started = performance.now();
  const session = readSessionRows(SESSION, file, 5);
  const elapsed = performance.now() - started;
  writer.kill();

  assert.equal(session.ok, true, "a read-only query succeeds while the writer holds a transaction");
  assert.ok(elapsed < 2000, `the read is not blocked by the write (${Math.round(elapsed)} ms)`);
  assert.doesNotMatch(session.rows.map((row) => row.text ?? "").join("\n"), /UNCOMMITTED-ROW/, "uncommitted rows are invisible");
  assert.equal(session.userMessages, 2, "the committed data is intact");
});

test("the database location follows ZCode's own order of precedence", () => {
  const home = tempDir("advisor-mode-home-db-");
  const configFile = path.join(home, ".zcode", "cli", "config.json");
  fs.mkdirSync(path.dirname(configFile), { recursive: true });
  fs.writeFileSync(configFile, JSON.stringify({ storage: { sessionDbPath: "~/custom/sessions.sqlite" } }));

  assert.deepEqual(sessionDbFile({ ZCODE_SESSION_DB_PATH: "~/a.sqlite" }, home), { file: path.join(home, "a.sqlite"), source: "env" });
  assert.deepEqual(sessionDbFile({ ZCODE_SESSION_DB: "/b.sqlite" }, home), { file: "/b.sqlite", source: "env" });
  assert.deepEqual(sessionDbFile({}, home), { file: path.join(home, "custom", "sessions.sqlite"), source: "zcode-config" });

  fs.writeFileSync(configFile, JSON.stringify({ storage: { dir: "~/elsewhere" } }));
  const pluginData = path.join(home, ".zcode", "cli", "plugins", "data", "advisor-mode@advisor-mode-plugins");
  assert.deepEqual(sessionDbFile({ ZCODE_PLUGIN_DATA: pluginData }, home), { file: path.join(home, ".zcode", "cli", "db", "db.sqlite"), source: "derived-from-plugin-data" });
  assert.deepEqual(sessionDbFile({}, home), { file: path.join(home, "elsewhere", "cli", "db", "db.sqlite"), source: "zcode-config" });

  fs.rmSync(configFile);
  assert.deepEqual(sessionDbFile({}, home), { file: path.join(home, ".zcode", "cli", "db", "db.sqlite"), source: "default" });
});

test("secret shapes are masked in the excerpt only, and the executor's brief is not rewritten", needsSqlite, () => {
  const secret = "sk-FAKE-fixture-not-a-real-key-0000";
  const prompt = attachPrompt(
    writeRows([{ role: "user", parts: [{ type: "text", text: `key is ${secret} and Authorization: Bearer QWERTYUIOPASDFGHJKLZXCVBNM` }] }]),
    `简报里也有 ${secret}`,
  );
  const [brief, excerpt] = prompt.split("<!-- advisor-mode:transcript-attached v1 -->");
  assert.ok(brief.includes(secret));
  assert.doesNotMatch(excerpt, new RegExp(`${secret}|QWERTYUIOPASDFGHJKLZXCVBNM`));
  assert.equal((excerpt.match(/\[已脱敏\]/g) || []).length, 2);
  assert.equal(redactSecrets("nothing secret here").count, 0);
});

test("extractItems drops what it cannot use and never forwards raw rows", () => {
  const { items, counts } = extractItems([{ type: "timeline" }, null, { type: "text", text: "   " }, { role: "user", type: "text", text: "ok" }]);
  assert.deepEqual(items.map((item) => item.text), ["ok"]);
  assert.equal(counts.ignored, 3);
});

test("the debug log records sizes and counts, never conversation content", needsSqlite, () => {
  const env = attachEnv(writeRows(CONVERSATION));
  runHook({ event: "PreToolUse", input: advisorCall("简报正文"), env });
  const log = fs.readFileSync(path.join(env.ZCODE_PLUGIN_DATA, "hook-debug.log"), "utf8");
  assert.match(log, /"attached":true/);
  assert.match(log, /"dbSource":"env"/);
  assert.match(log, /"userMessages":2/);
  assert.doesNotMatch(log, /别的都不要动|NOTIFICATION-TEXT|简报正文/);
});

test("CLI: a PreToolUse event prints one JSON line within the byte budget", needsSqlite, () => {
  const env = attachEnv(writeRows(CONVERSATION));
  const run = spawnSync(process.execPath, [SCRIPT, "PreToolUse"], {
    input: JSON.stringify(advisorCall("简报正文")),
    env: { ...process.env, USERPROFILE: FAKE_HOME, HOME: FAKE_HOME, ...env },
    encoding: "utf8",
  });
  assert.equal(run.status, 0);
  const lines = run.stdout.trim().split("\n");
  assert.equal(lines.length, 1);
  assert.ok(Buffer.byteLength(run.stdout, "utf8") <= 30000);
  assert.equal(JSON.parse(lines[0]).hookSpecificOutput.updatedInput.subagent_type, "advisor");
});
