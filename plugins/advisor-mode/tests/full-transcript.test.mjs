import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";

import { redactSecrets, runHook as runHookWith } from "../scripts/advisor-hook.mjs";
import { paginate, parseArgs, readTranscript } from "../scripts/read-transcript.mjs";

const require = createRequire(import.meta.url);
const HERE = path.dirname(fileURLToPath(import.meta.url));
const SCRIPT = path.join(HERE, "..", "scripts", "read-transcript.mjs");

const tempDirs = [];
function tempDir(prefix) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}
after(() => {
  for (const dir of tempDirs) fs.rmSync(dir, { recursive: true, force: true });
});

const FAKE_HOME = tempDir("advisor-mode-full-home-");
const runHook = (args) => runHookWith({ home: FAKE_HOME, ...args });

let sqlite = null;
try {
  sqlite = require("node:sqlite");
} catch {}
const needsSqlite = { skip: sqlite ? false : "node:sqlite is not available in this Node" };

const SESSION = "sess_full";
const OTHER = "sess_full_other";
const LONG_OUTPUT = `OUTPUT-START ${"x".repeat(2000)} OUTPUT-END`;

function writeRows(rows) {
  const file = path.join(tempDir("advisor-mode-full-db-"), "zcode.sqlite");
  const db = new sqlite.DatabaseSync(file);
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
  { role: "assistant", parts: [{ type: "step-start" }, { type: "reasoning", text: "REASONING-SHOULD-NOT-APPEAR" }, { type: "text", text: "我先读文件" }] },
  { role: "assistant", parts: [{ type: "tool", tool: "Bash", callID: "c1", state: { status: "completed", title: "Bash", input: { command: "cat huge.log" }, output: LONG_OUTPUT } }] },
  { role: "user", synthetic: true, parts: [{ type: "text", text: "<system-reminder>SYNTHETIC-NOISE</system-reminder>" }] },
  { role: "user", synthetic: true, parts: [{ type: "text", text: "<task-notification>\n<task-id>agent_x</task-id>\nADVISOR-NOTIFICATION\n</task-notification>" }] },
  { role: "user", parts: [{ type: "text", text: "补充：顺便把日志也改一下" }] },
];

const advisorCall = (prompt, sessionId = SESSION, subagent = "advisor") => ({
  session_id: sessionId,
  tool_name: "Agent",
  tool_input: { description: "顾问复核", prompt, subagent_type: subagent },
});

function flagsEnv(dbFile, flags) {
  const dir = tempDir("advisor-mode-full-env-");
  fs.writeFileSync(path.join(dir, "flags.json"), JSON.stringify(flags));
  return { ZCODE_PLUGIN_DATA: dir, ZCODE_SESSION_DB_PATH: dbFile };
}

test("readTranscript returns every message and full tool input/output for the current session only", needsSqlite, () => {
  const file = writeRows([...CONVERSATION, { session: OTHER, role: "user", parts: [{ type: "text", text: "OTHER-SESSION-SECRET" }] }]);
  const result = readTranscript(SESSION, file);
  assert.equal(result.ok, true);
  assert.equal(result.entryCount, 5);
  assert.match(result.text, /把超时改成 60，别的都不要动/);
  assert.match(result.text, /我先读文件/);
  assert.ok(result.text.includes(LONG_OUTPUT), "the full tool output is kept, not clipped");
  assert.match(result.text, /工具调用 Bash/);
  assert.match(result.text, /cat huge\.log/);
  assert.match(result.text, /ADVISOR-NOTIFICATION/);
  assert.match(result.text, /补充：顺便把日志也改一下/);
  assert.doesNotMatch(result.text, /REASONING-SHOULD-NOT-APPEAR|SYNTHETIC-NOISE|OTHER-SESSION-SECRET/);
});

test("readTranscript masks secret shapes and reports failures without throwing", needsSqlite, () => {
  const secret = "sk-FAKE-full-fixture-not-a-real-key-0000";
  const file = writeRows([{ role: "user", parts: [{ type: "text", text: `key is ${secret}` }] }]);
  const result = readTranscript(SESSION, file);
  assert.equal(result.ok, true);
  assert.doesNotMatch(result.text, new RegExp(secret));
  assert.match(result.text, /\[已脱敏\]/);
  assert.ok(result.redactions >= 1);
  assert.equal(redactSecrets("ok").count, 0);

  assert.deepEqual(readTranscript("", file), { ok: false, reason: "no-session-id" });
  assert.deepEqual(readTranscript(SESSION, "/no-database-here.sqlite"), { ok: false, reason: "db-unreadable" });
  const empty = path.join(tempDir("advisor-mode-full-empty-"), "empty.sqlite");
  new sqlite.DatabaseSync(empty).close();
  const failed = readTranscript(SESSION, empty);
  assert.equal(failed.ok, false);
  assert.equal(failed.reason, "query-failed");
  assert.equal(failed.stage, "schema_migration");
});

test("paginate splits safely on UTF-8 boundaries and can read the whole transcript page by page", () => {
  const text = "〔1〕用户\n" + "测".repeat(300) + "END";
  const first = paginate(text, 0, 300);
  assert.ok(first.chunkBytes <= 300);
  assert.equal(first.done, false);
  assert.doesNotMatch(first.chunk, /\uFFFD/);
  let seen = first.chunk;
  let page = first;
  let guard = 0;
  while (!page.done && guard++ < 100) {
    page = paginate(text, page.nextOffset, 300);
    assert.doesNotMatch(page.chunk, /\uFFFD/);
    seen += page.chunk;
  }
  assert.equal(page.done, true);
  assert.equal(seen, text);
  const past = paginate(text, text.length + 10, 300);
  assert.equal(past.done, true);
  assert.equal(past.chunk, "");
});

test("CLI prints one page with the exact next-page command, and exits non-zero on read errors", needsSqlite, () => {
  const file = writeRows(CONVERSATION);
  const first = spawnSync(process.execPath, [SCRIPT, "--db", file, "--session", SESSION, "--max-bytes", "300"], { encoding: "utf8" });
  assert.equal(first.status, 0, first.stderr);
  assert.match(first.stdout, /完整对话记录/);
  assert.match(first.stdout, /下一页：node/);
  assert.match(first.stdout, /--offset \d+/);
  assert.match(first.stdout, /--session 'sess_full'/);
  assert.match(first.stdout, /把超时改成 60/);

  const bad = spawnSync(process.execPath, [SCRIPT, "--db", "/no-database-here.sqlite", "--session", SESSION], { encoding: "utf8" });
  assert.equal(bad.status, 1);
  assert.match(bad.stderr, /读取完整对话失败/);
  assert.throws(() => parseArgs([]), /缺少 --db/);
  assert.equal(parseArgs(["--help"]).help, true);
});

test("fullTranscript injects a read-only helper command into advisor calls within the output budget", needsSqlite, () => {
  const file = writeRows(CONVERSATION);
  const env = flagsEnv(file, { fullTranscript: true });
  const out = runHook({ event: "PreToolUse", input: advisorCall("简报正文"), env });
  const prompt = out.hookSpecificOutput.updatedInput.prompt;
  assert.ok(prompt.startsWith("简报正文\n\n<!-- advisor-mode:full-transcript v1 -->"));
  assert.match(prompt, /read-transcript\.mjs/);
  assert.match(prompt, /--db '.*zcode\.sqlite'/);
  assert.match(prompt, /--session 'sess_full'/);
  assert.match(prompt, /12000/);
  assert.ok(Buffer.byteLength(JSON.stringify(out), "utf8") <= 30000);

  // Other subagents and already-annotated briefs are left alone.
  assert.deepEqual(runHook({ event: "PreToolUse", input: advisorCall("简报", SESSION, "Explore"), env }), {});
  assert.deepEqual(runHook({ event: "PreToolUse", input: advisorCall("简报 <!-- advisor-mode:full-transcript v1 -->"), env }), {});
  // Missing session id or unreadable database: the call goes through unchanged.
  assert.deepEqual(runHook({ event: "PreToolUse", input: { ...advisorCall("简报"), session_id: undefined }, env }), {});
  assert.deepEqual(runHook({ event: "PreToolUse", input: advisorCall("简报"), env: flagsEnv("/no-database-here.sqlite", { fullTranscript: true }) }), {});
  // A brief that leaves no room: unchanged and logged as over-byte-budget, with no prompt content.
  const bigEnv = flagsEnv(file, { fullTranscript: true });
  assert.deepEqual(runHook({ event: "PreToolUse", input: advisorCall("简".repeat(11000)), env: bigEnv }), {});
  const log = fs.readFileSync(path.join(bigEnv.ZCODE_PLUGIN_DATA, "hook-debug.log"), "utf8");
  assert.match(log, /"fullTranscript":false/);
  assert.match(log, /"fullReason":"over-byte-budget"/);
  assert.doesNotMatch(log, /简/);
});

test("attachTranscript and fullTranscript can both be on and still fit the hook budget", needsSqlite, () => {
  const file = writeRows(CONVERSATION);
  const env = flagsEnv(file, { attachTranscript: true, fullTranscript: true });
  const out = runHook({ event: "PreToolUse", input: advisorCall("简报正文"), env });
  const prompt = out.hookSpecificOutput.updatedInput.prompt;
  assert.match(prompt, /<!-- advisor-mode:full-transcript v1 -->/);
  assert.match(prompt, /<!-- advisor-mode:transcript-attached v1 -->/);
  assert.match(prompt, /把超时改成 60/);
  assert.ok(Buffer.byteLength(JSON.stringify(out), "utf8") <= 30000);
  const log = fs.readFileSync(path.join(env.ZCODE_PLUGIN_DATA, "hook-debug.log"), "utf8");
  assert.match(log, /"fullTranscript":true/);
  assert.match(log, /"attached":true/);
  assert.doesNotMatch(log, /简报正文|把超时改成 60/);
});

test("fullTranscript alone leaves the final-review gate inert", needsSqlite, () => {
  const env = flagsEnv(writeRows(CONVERSATION), { fullTranscript: true });
  assert.deepEqual(runHook({ event: "UserPromptSubmit", input: { session_id: SESSION, prompt: "/advisor 开始" }, env }), {});
  runHook({ event: "PostToolUse", input: { session_id: SESSION, tool_name: "Write", tool_input: { file_path: "a.txt" } }, env });
  assert.deepEqual(runHook({ event: "Stop", input: { session_id: SESSION }, env }), {});
});

test("the advisor prompt and command define conflict handling and the over-scope check", () => {
  const command = fs.readFileSync(path.join(HERE, "..", "commands", "advisor.md"), "utf8");
  const shortCommand = fs.readFileSync(path.join(HERE, "..", "templates", "short-commands", "advisor.md"), "utf8");
  const template = fs.readFileSync(path.join(HERE, "..", "templates", "advisor.md"), "utf8");
  for (const text of [command, shortCommand]) {
    assert.match(text, /与顾问有分歧/);
    assert.match(text, /顾问不可用（原因）/);
    assert.match(text, /带新证据再问下一个优先级的顾问/);
    assert.match(text, /只有分歧会影响结果对错时，才带新证据再咨询一次/);
  }
  assert.match(template, /超出了用户的要求/);
  assert.match(template, /撤回或修正它/);
  assert.match(template, /分页读取对话记录不计入这个上限/);
  for (const name of ["README.md", "README_CN.md"]) {
    const readme = fs.readFileSync(path.join(HERE, "..", name), "utf8");
    assert.match(readme, /fullTranscript/);
    assert.match(readme, /与顾问有分歧/);
    assert.match(readme, /顾问不可用（原因）/);
  }
});
