#!/usr/bin/env node
/**
 * Read-only paged transcript reader for the optional fullTranscript setting.
 *
 * The hook injects a command into the advisor's prompt; the advisor runs this with Bash
 * when it needs the complete conversation (all messages, tool calls and results). It opens
 * ZCode's session database read-only, queries only the requested session, never writes
 * anything, and prints one page with a footer naming the exact next-page command.
 *
 * Usage:
 *   node read-transcript.mjs --db <path> --session <id> [--offset <chars>] [--max-bytes <bytes>]
 */
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

import { redactSecrets } from "./advisor-hook.mjs";

const require = createRequire(import.meta.url);
const DEFAULT_MAX_BYTES = 12000;
const MAX_BYTES_LIMIT = 200000;
const USAGE = "用法：node read-transcript.mjs --db <会话数据库路径> --session <会话 id> [--offset <字符位置>] [--max-bytes <字节数>]";

export function parseArgs(argv) {
  const args = { offset: 0, maxBytes: DEFAULT_MAX_BYTES, help: false };
  for (let i = 0; i < argv.length; i++) {
    const token = argv[i];
    if (token === "--help" || token === "-h") args.help = true;
    else if (token === "--db") args.db = argv[++i];
    else if (token === "--session") args.session = argv[++i];
    else if (token === "--offset") args.offset = Number.parseInt(argv[++i], 10);
    else if (token === "--max-bytes") args.maxBytes = Number.parseInt(argv[++i], 10);
    else throw new Error(`未知参数：${token}`);
  }
  if (args.help) return args;
  if (!args.db) throw new Error("缺少 --db");
  if (!args.session) throw new Error("缺少 --session");
  if (!Number.isFinite(args.offset) || args.offset < 0) throw new Error("--offset 必须是非负整数");
  if (!Number.isFinite(args.maxBytes) || args.maxBytes < 64) args.maxBytes = DEFAULT_MAX_BYTES;
  args.maxBytes = Math.min(args.maxBytes, MAX_BYTES_LIMIT);
  return args;
}

function textOf(value) {
  if (typeof value === "string") return value;
  if (value == null) return "";
  try {
    return JSON.stringify(value, null, 2);
  } catch {
    return String(value);
  }
}

function shellQuote(value) {
  return `'${String(value).replace(/'/g, "'\\''")}'`;
}

function renderEntry(index, data, owner) {
  const synthetic = owner?.synthetic === true || data.synthetic === true;
  if (data.type === "text") {
    const text = typeof data.text === "string" ? data.text : "";
    if (!text.trim()) return null;
    if (synthetic) {
      if (!text.includes("<task-notification>")) return null;
      return `〔${index}〕后台通知\n${text}`;
    }
    const kind = owner?.role === "user" ? "用户" : owner?.role === "assistant" ? "助手" : "消息";
    return `〔${index}〕${kind}\n${text}`;
  }
  if (data.type === "tool") {
    if (synthetic) return null;
    const state = data.state && typeof data.state === "object" ? data.state : data;
    const name = String(state.title ?? data.tool?.name ?? data.name ?? data.tool ?? "tool");
    const input = state.input ?? data.input;
    const output = state.output ?? data.output;
    const lines = [`〔${index}〕工具调用 ${name}`];
    if (input !== undefined) lines.push(`输入：\n${textOf(input)}`);
    if (output !== undefined) lines.push(`输出：\n${textOf(output)}`);
    if (state.error !== undefined) lines.push(`错误：\n${textOf(state.error)}`);
    return lines.join("\n");
  }
  return null;
}

export function readTranscript(sessionId, dbFile) {
  if (!sessionId) return { ok: false, reason: "no-session-id" };
  let sqlite;
  try {
    sqlite = require("node:sqlite");
  } catch {
    return { ok: false, reason: "node-sqlite-unavailable" };
  }
  let db;
  try {
    db = new sqlite.DatabaseSync(dbFile, { readOnly: true });
  } catch {
    return { ok: false, reason: "db-unreadable" };
  }
  let stage = "begin";
  try {
    db.exec("begin deferred");
    stage = "schema_migration";
    const migration = db.prepare("select max(id) as id from schema_migration").get()?.id ?? null;
    stage = "messages";
    const messages = new Map();
    for (const m of db
      .prepare("select id, json_extract(data,'$.role') as role, coalesce(json_extract(data,'$.synthetic'), 0) as synthetic from message where session_id = ?")
      .all(sessionId)) {
      messages.set(m.id, { role: m.role, synthetic: m.synthetic === 1 || m.synthetic === true });
    }
    stage = "parts";
    const parts = db
      .prepare("select id, message_id, data from part where session_id = ? order by ifnull(sequence, time_created), time_created, id")
      .all(sessionId);
    const entries = [];
    for (const row of parts) {
      let data;
      try {
        data = JSON.parse(row.data);
      } catch {
        continue;
      }
      if (!data || typeof data !== "object") continue;
      const entry = renderEntry(entries.length + 1, data, messages.get(row.message_id));
      if (entry) entries.push(entry);
    }
    db.exec("rollback");
    const redacted = redactSecrets(entries.join("\n\n"));
    return {
      ok: true,
      text: redacted.text,
      entryCount: entries.length,
      redactions: redacted.count,
      migration,
    };
  } catch (err) {
    return { ok: false, reason: "query-failed", stage, errorCode: String(err?.code ?? err?.errcode ?? "") || undefined };
  } finally {
    try {
      db.exec("rollback");
    } catch {}
    try {
      db.close();
    } catch {}
  }
}

export function paginate(text, offset = 0, maxBytes = DEFAULT_MAX_BYTES) {
  const totalChars = text.length;
  const totalBytes = Buffer.byteLength(text, "utf8");
  let start = Math.max(0, Math.min(Number.isFinite(offset) ? Math.floor(offset) : 0, totalChars));
  // Never start in the middle of a surrogate pair.
  if (start > 0 && start < totalChars && /[\uDC00-\uDFFF]/.test(text[start]) && /[\uD800-\uDBFF]/.test(text[start - 1])) start--;
  const limit = Math.max(64, Math.min(Number.isFinite(maxBytes) ? Math.floor(maxBytes) : DEFAULT_MAX_BYTES, MAX_BYTES_LIMIT));
  const buf = Buffer.from(text.slice(start), "utf8");
  let cut = Math.min(buf.length, limit);
  // Do not cut in the middle of a UTF-8 character.
  while (cut > 0 && cut < buf.length && (buf[cut] & 0xc0) === 0x80) cut--;
  const chunk = buf.subarray(0, cut).toString("utf8");
  const nextOffset = start + chunk.length;
  return {
    chunk,
    start,
    nextOffset,
    done: nextOffset >= totalChars,
    totalChars,
    totalBytes,
    chunkBytes: Buffer.byteLength(chunk, "utf8"),
    limit,
  };
}

function formatPage(result, page, { scriptPath, db, session, maxBytes }) {
  const header =
    `〔完整对话记录〕共 ${result.entryCount} 条，正文 ${page.totalChars} 个字符 / ${page.totalBytes} 字节` +
    `（本次从第 ${page.start} 个字符开始，输出 ${page.chunkBytes} 字节；已尽力脱敏 ${result.redactions} 处）`;
  const body = page.chunk || (page.totalChars === 0 ? "（当前会话没有可读取的对话记录）" : "（没有更多内容）");
  const next =
    page.done
      ? "〔已到结尾〕"
      : `〔还有后续〕下一页：node ${shellQuote(scriptPath)} --db ${shellQuote(db)} --session ${shellQuote(session)} --offset ${page.nextOffset} --max-bytes ${maxBytes}`;
  return [header, "---", body, "---", next, ""].join("\n");
}

function main(argv) {
  try {
    const args = parseArgs(argv);
    if (args.help) {
      console.log(USAGE);
      return 0;
    }
    const result = readTranscript(args.session, args.db);
    if (!result.ok) {
      process.stderr.write(`读取完整对话失败：${result.reason}${result.stage ? `（${result.stage}）` : ""}\n`);
      return 1;
    }
    const page = paginate(result.text, args.offset, args.maxBytes);
    const scriptPath = path.resolve(process.argv[1] || fileURLToPath(import.meta.url));
    console.log(formatPage(result, page, { scriptPath, db: args.db, session: args.session, maxBytes: page.limit }));
    return 0;
  } catch (err) {
    process.stderr.write(`读取完整对话失败：${err?.message ?? err}\n`);
    return 1;
  }
}

const isDirectRun = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isDirectRun) process.exitCode = main(process.argv.slice(2));
