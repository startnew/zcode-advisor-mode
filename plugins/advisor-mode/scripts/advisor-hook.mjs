#!/usr/bin/env node
/**
 * advisor-mode lifecycle hooks.
 *
 * Three independent settings, all off by default:
 *
 *   enforceFinalReview  A turn that edited files must consult an advisor subagent
 *                       after the last edit before it may end (Stop gate).
 *   attachTranscript    (experimental) When the executor calls an advisor subagent, an
 *                       excerpt of the real conversation is appended to the brief. The
 *                       excerpt is read, read-only, from ZCode's own session database
 *                       for the current session only.
 *   fullTranscript      (experimental) Append a read-only helper command so the advisor
 *                       can page through the complete current-session transcript itself.
 *
 * Protocol (ZCode hooks): one JSON line on stdin, a JSON object on stdout.
 * This script always exits 0 and prints nothing unless it has a protocol
 * result, so a bug or a missing state file can never block a session.
 * Diagnostics go to stderr and to a small log in the plugin data directory.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

const require = createRequire(import.meta.url);

const ADVISOR_AGENTS = new Set(["advisor", "advisor-2", "advisor-3"]);
const EDIT_TOOLS = new Set(["Write", "Edit", "MultiEdit", "NotebookEdit"]);
const AGENT_TOOLS = new Set(["Agent", "Task"]);
const MAX_BLOCKS_PER_TURN = 1;
const MAX_LOG_BYTES = 512 * 1024;

/** ZCode keeps hook stdout to 32768 bytes by default; staying below it is what makes the rewrite arrive intact. */
const MAX_OUTPUT_BYTES = 30000;
const MAX_ATTACHMENT_BYTES = 16384;

/** How much of the conversation is read and kept. */
const RECENT_ROWS = 240;
const NOTIFICATION_ROWS = 3;
const KEEP = { currentUser: 1500, firstUser: 3000, user: 1200, advisor: 2500, notification: 800, assistant: 600 };
const KEEP_COUNTS = { advisor: 2, notification: 3, assistant: 2, tool: 12 };
const TOOL_INPUT_BYTES = 300;
const TOOL_OUTPUT_BYTES = 400;
const NOTIFICATION_BYTES = 3000;

const ATTACH_MARKER = "<!-- advisor-mode:transcript-attached v1 -->";
const FULL_MARKER = "<!-- advisor-mode:full-transcript v1 -->";
const FULL_SCRIPT = fileURLToPath(new URL("./read-transcript.mjs", import.meta.url));

function shellQuote(value) {
  return `'${String(value).replace(/'/g, "'\\''")}'`;
}

function buildFullTranscriptBlock(sessionId, dbFile) {
  const command = `node ${shellQuote(FULL_SCRIPT)} --db ${shellQuote(dbFile)} --session ${shellQuote(sessionId)}`;
  return [
    FULL_MARKER,
    "## 完整对话读取说明（插件自动附加，不是执行者写的）",
    "本次对话的完整记录可以从 ZCode 的会话数据库只读读取（只查当前会话，不写文件）。需要核对执行者的转述，或查看简报省略的工具调用和结果时，用 Bash 运行：",
    "```bash",
    command,
    "```",
    "脚本默认每次最多输出 12000 字节，结尾会给出下一页命令；可以用 `--offset <字符位置>` 和 `--max-bytes <字节数>` 翻页。按需阅读即可，不必每次读完；分页读取对话记录的工具调用不计入顾问模板里的 10 次核对限制。记录包含用户/助手消息、工具调用输入与输出、后台通知，不包含推理过程和系统提示；已尽力脱敏，但仍可能含敏感信息，只用于本次审阅，不要写入文件。如果不需要，按原简报审阅即可。",
  ].join("\n");
}

/** Command names that turn the mode on or off, in both spellings. */
const ON_NAMES = new Set(["advisor", "advisor-mode:advisor"]);
const OFF_NAMES = new Set(["advisor-off", "advisor-mode:off"]);

const BLOCK_REASON =
  "顾问模式的强制终审已开启：这一轮改过文件，但改完之后还没有咨询顾问。" +
  "请先把产物保存好，再调用 advisor 子代理做完成前复核，拿到建议后再结束。" +
  "如果所有顾问都不可用，在回复里如实说明原因，然后结束。";

const ON_REMINDER =
  "本条请求开启了顾问模式，并且已开启强制终审：这一轮只要改了文件，就必须在改完之后咨询顾问（advisor、advisor-2 或 advisor-3）才能结束。";

/** Only secret shapes with a distinctive prefix are masked; this is best effort, not a guarantee. */
const SECRET_PATTERNS = [
  /\bsk-[A-Za-z0-9_-]{16,}/g,
  /\bBearer\s+[A-Za-z0-9._~+/=-]{16,}/gi,
  /\bgh[pousr]_[A-Za-z0-9]{20,}/g,
  /\bAKIA[0-9A-Z]{16}\b/g,
  /\b(?:api[_-]?key|secret|password|passwd|access[_-]?token|token)\s*[:=]\s*["']?[^\s"',;<>&]{8,}/gi,
];
const REDACTED = "[已脱敏]";

const utf8 = (s) => Buffer.byteLength(s, "utf8");

/* ------------------------------------------------------------------ */
/* Settings                                                            */
/* ------------------------------------------------------------------ */

/** The candidate locations of ZCode's own config file, most specific first. */
function zcodeConfigCandidates(env, home) {
  const candidates = [];
  if (env.ZCODE_PLUGIN_DATA) {
    // <ZCode user dir>/cli/plugins/data/<plugin id>  ->  <ZCode user dir>/cli/config.json
    candidates.push(path.join(path.dirname(path.dirname(path.dirname(env.ZCODE_PLUGIN_DATA))), "config.json"));
  }
  try {
    candidates.push(path.join(home, ".zcode", "cli", "config.json"));
  } catch {}
  return candidates;
}

function readZCodeConfig(env, home) {
  for (const candidate of zcodeConfigCandidates(env, home)) {
    try {
      const config = JSON.parse(fs.readFileSync(candidate, "utf8"));
      if (config && typeof config === "object") return { config, configFile: candidate };
    } catch {}
  }
  return null;
}

/**
 * Finds the three settings. ZCode does not pass plugin settings to hooks (verified against the
 * ZCode program), so two sources are tried in order, and the one that answered is logged:
 *   1. flags.json in the plugin data directory, as a manual override;
 *   2. ZCode's own config file, where the plugin settings page stores plugin options.
 * When nothing is found all settings are off and the hook stays inert.
 */
export function resolveFlags(env, data, home, pluginId = env.ZCODE_PLUGIN_ID) {
  const flags = { enforce: false, attach: false, full: false };
  try {
    const manual = JSON.parse(fs.readFileSync(path.join(data, "flags.json"), "utf8"));
    if (manual && typeof manual === "object") {
      flags.enforce = manual.enforceFinalReview === true;
      flags.attach = manual.attachTranscript === true;
      flags.full = manual.fullTranscript === true;
      return { flags, source: "flags-file" };
    }
  } catch {}

  const id = String(pluginId || "advisor-mode@advisor-mode-plugins");
  const ids = [id, id.split("@")[0]];
  const read = readZCodeConfig(env, home);
  const options = read?.config?.plugins?.options;
  if (options && typeof options === "object") {
    const key = Object.keys(options).find((k) => ids.includes(k));
    if (key !== undefined) {
      flags.enforce = options[key]?.enforceFinalReview === true;
      flags.attach = options[key]?.attachTranscript === true;
      flags.full = options[key]?.fullTranscript === true;
      return { flags, source: "zcode-config" };
    }
    return { flags, source: "no-entry-for-plugin" };
  }
  return { flags, source: "config-unreadable" };
}

/** Where ZCode keeps its session database, resolved in ZCode's own order of precedence. */
export function sessionDbFile(env, home) {
  const fromEnv = env.ZCODE_SESSION_DB_PATH || env.ZCODE_SESSION_DB;
  if (fromEnv) return { file: expandHome(fromEnv, home), source: "env" };
  const storage = readZCodeConfig(env, home)?.config?.storage;
  if (storage?.sessionDbPath) return { file: expandHome(storage.sessionDbPath, home), source: "zcode-config" };
  if (env.ZCODE_PLUGIN_DATA) {
    const cliDir = path.dirname(path.dirname(path.dirname(env.ZCODE_PLUGIN_DATA)));
    return { file: path.join(cliDir, "db", "db.sqlite"), source: "derived-from-plugin-data" };
  }
  if (storage?.dir) return { file: path.join(expandHome(storage.dir, home), "cli", "db", "db.sqlite"), source: "zcode-config" };
  return { file: path.join(home, ".zcode", "cli", "db", "db.sqlite"), source: "default" };
}

function expandHome(p, home) {
  if (p === "~") return home;
  if (p.startsWith("~/") || p.startsWith("~\\")) return path.join(home, p.slice(2));
  return p;
}

/* ------------------------------------------------------------------ */
/* ZCode's session database (read-only, current session only)          */
/* ------------------------------------------------------------------ */

/**
 * Reads the current session's user messages and its most recent rows from ZCode's session database.
 * Nothing is written, no other session is read, and every failure comes back as a reason
 * so the caller can let the advisor call through unchanged.
 */
export function readSessionRows(sessionId, dbFile, recentLimit = RECENT_ROWS) {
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
  // All queries run inside one read transaction so they see the same snapshot even while ZCode is writing.
  let stage = "begin";
  try {
    db.exec("begin deferred");
    stage = "schema_migration";
    const migration = db.prepare("select max(id) as id from schema_migration").get()?.id ?? null;
    stage = "messages";
    const messages = new Map();
    for (const m of db.prepare("select id, json_extract(data,'$.role') as role, coalesce(json_extract(data,'$.synthetic'), 0) as synthetic from message where session_id = ?").all(sessionId)) {
      messages.set(m.id, { role: m.role, synthetic: m.synthetic === 1 || m.synthetic === true });
    }
    stage = "user_texts";
    const userTexts = db
      .prepare(
        "select p.id, p.sequence, p.time_created, json_extract(p.data,'$.text') as text " +
          "from part p join message m on m.id = p.message_id " +
          "where p.session_id = ? and json_extract(p.data,'$.type') = 'text' " +
          "and json_extract(m.data,'$.role') = 'user' " +
          "and coalesce(json_extract(m.data,'$.synthetic'), 0) = 0 " +
          "and coalesce(json_extract(p.data,'$.synthetic'), 0) = 0 " +
          "order by ifnull(p.sequence, p.time_created), p.time_created, p.id",
      )
      .all(sessionId);
    stage = "recent";
    // Newest N rows, then flipped to chronological order: the newest are what the advisor should see.
    const recent = db
      .prepare("select id, message_id, data, ifnull(sequence, time_created) as ord from part where session_id = ? order by ifnull(sequence, time_created) desc, time_created desc, id desc limit ?")
      .all(sessionId, recentLimit)
      .reverse();

    // Earlier advisor replies arrive as background notifications and can lie outside the recent window.
    stage = "notifications";
    const notifications = db
      .prepare(
        "select id, message_id, data, ifnull(sequence, time_created) as ord from part where session_id = ? and json_extract(data,'$.type') = 'text' " +
          "and json_extract(data,'$.text') like '%<task-notification>%' " +
          "order by ifnull(sequence, time_created) desc, time_created desc, id desc limit ?",
      )
      .all(sessionId, NOTIFICATION_ROWS)
      .reverse();

    const rows = [];
    const seen = new Set();
    for (const u of userTexts) {
      if (typeof u.text !== "string" || !u.text.trim()) continue;
      seen.add(u.id);
      rows.push({ order: u.sequence ?? u.time_created ?? 0, row: { id: u.id, role: "user", type: "text", text: u.text } });
    }
    for (const n of notifications) {
      const text = safeJson(n.data)?.text;
      if (typeof text !== "string") continue;
      seen.add(n.id);
      rows.push({ order: n.ord ?? 0, row: { id: n.id, role: "user", type: "text", synthetic: true, text } });
    }
    for (const r of recent) {
      if (seen.has(r.id)) continue; // a user message already added above wins over the bare row
      const owner = messages.get(r.message_id);
      const synthetic = owner?.synthetic === true;
      // Only notifications are worth keeping among synthetic rows; skip parsing the rest.
      if (synthetic) {
        const text = safeJson(r.data)?.text;
        if (typeof text !== "string" || !text.includes("<task-notification>")) continue;
        rows.push({ order: r.ord ?? 0, row: { id: r.id, role: owner.role, type: "text", synthetic: true, text } });
        continue;
      }
      const data = safeJson(r.data);
      if (!data || typeof data !== "object" || typeof data.type !== "string") continue;
      rows.push({ order: r.ord ?? 0, row: { ...data, id: r.id, role: owner?.role } });
    }
    rows.sort((a, b) => a.order - b.order);
    db.exec("rollback");
    return {
      ok: true,
      rows: rows.map((entry) => entry.row),
      userMessages: userTexts.length,
      notifications: notifications.length,
      recentRows: recent.length,
      migration,
    };
  } catch (err) {
    // Never log the message text: it can contain fragments of conversation data.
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

function safeJson(text) {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

/* ------------------------------------------------------------------ */
/* State                                                               */
/* ------------------------------------------------------------------ */

function dataDir(env) {
  return env.ZCODE_PLUGIN_DATA || path.join(os.tmpdir(), "zcode-advisor-mode");
}

function statePath(data, sessionId) {
  const safe = String(sessionId || "default").replace(/[^a-zA-Z0-9_-]/g, "_");
  return path.join(data, "state", `${safe}.json`);
}

function loadState(file) {
  try {
    const parsed = JSON.parse(fs.readFileSync(file, "utf8"));
    return parsed && typeof parsed === "object" ? parsed : {};
  } catch {
    return {};
  }
}

function saveState(file, state) {
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, JSON.stringify(state), "utf8");
  } catch (err) {
    process.stderr.write(`[advisor-mode] cannot save state: ${err?.message ?? err}\n`);
  }
}

function deleteState(file) {
  try {
    fs.rmSync(file, { force: true });
  } catch {}
}

/** The last position at which any of the patterns matches, or -1. */
function lastMatch(text, patterns) {
  let last = -1;
  for (const pattern of patterns) {
    pattern.lastIndex = 0;
    let match;
    while ((match = pattern.exec(text)) !== null) {
      last = Math.max(last, match.index);
      if (match.index === pattern.lastIndex) pattern.lastIndex++;
    }
  }
  return last;
}


const EXPANDED = /^Run custom command \/[a-z0-9:_-]+\./i;

/**
 * true / false when the prompt runs one of this plugin's commands, null when it does not.
 * Only structural facts count. ZCode submits an expanded command as
 * "Run custom command /<name>." followed by the body, so the name comes from that
 * opening line when it is present. A command typed rather than expanded counts when it
 * stands as the first or the last token of the prompt. Prose inside a body, or a pasted
 * body that does not open with the expansion line, never flips the mode by itself.
 */
function detectOn(text, onNames, offNames) {
  if (!text) return null;
  const unescaped = text.split("\\/").join("/");

  const first = unescaped.trimStart().split("\n")[0] ?? "";
  const match = EXPANDED.exec(first);
  if (match) {
    const name = first.slice(match.index + "Run custom command /".length).replace(/\.$/u, "").trim().toLowerCase();
    if (onNames.has(name)) return true;
    if (offNames.has(name)) return false;
    return null;
  }

  // A command typed but not expanded counts when it stands as the first or the last token.
  const tokens = unescaped.trim().split(/\s+/);
  // Trailing punctuation is what a sentence does to a command, not part of its name.
  const nameOf = (token) => (token.startsWith("/") ? token.replace(/[.,;:!?。，；：！？、）)\]"']+$/u, "").slice(1).toLowerCase() : "");
  for (const token of [tokens[0], tokens.at(-1)]) {
    const name = nameOf(token ?? "");
    if (onNames.has(name)) return true;
    if (offNames.has(name)) return false;
  }
  return null;
}

/** One diagnostic line per event. Records names, counts and sizes only, never content. */
function logLine(data, fields) {
  try {
    fs.mkdirSync(data, { recursive: true });
    const file = path.join(data, "hook-debug.log");
    try {
      if (fs.statSync(file).size > MAX_LOG_BYTES) fs.renameSync(file, `${file}.1`);
    } catch {}
    fs.appendFileSync(file, `${JSON.stringify({ time: new Date().toISOString(), ...fields })}\n`, "utf8");
  } catch {}
}

function freshTurn(state) {
  state.lastEditSeq = 0;
  state.lastConsultSeq = 0;
  state.blocks = 0;
}

/* ------------------------------------------------------------------ */
/* Conversation excerpt                                                */
/* ------------------------------------------------------------------ */

const textOf = (value) => (typeof value === "string" ? value : value == null ? "" : JSON.stringify(value));

/** Keep the start and the end of a long value; the middle is rarely what decides a review. The result never exceeds maxBytes. */
function clip(value, maxBytes) {
  const s = textOf(value);
  if (utf8(s) <= maxBytes) return s;
  const buf = Buffer.from(s, "utf8");
  const label = ` …[已截断 ${sizeLabel(buf.length)}]… `;
  const available = Math.max(0, maxBytes - utf8(label));
  const head = Math.floor(available * 0.55);
  const tail = available - head;
  return `${buf.subarray(0, head).toString("utf8").replace(/\uFFFD+$/, "")}${label}${buf.subarray(buf.length - tail).toString("utf8").replace(/^\uFFFD+/, "")}`;
}

/** Keep only the end of a long value, for replies whose conclusion matters. */
function tail(value, maxBytes) {
  const s = textOf(value);
  if (utf8(s) <= maxBytes) return s;
  const label = " …[前面已截断]… ";
  const buf = Buffer.from(s, "utf8");
  const keep = Math.max(0, maxBytes - utf8(label));
  return `${label}${buf.subarray(buf.length - keep).toString("utf8").replace(/^\uFFFD+/, "")}`;
}

function sizeLabel(bytes) {
  return bytes < 1024 ? `${bytes} 字节` : `${(bytes / 1024).toFixed(1)}KB`;
}

/**
 * Turns session rows into ordered items. Rows carry either a `role` (their own), a `type`
 * (text / tool / reasoning / step markers), or both. Unrecognised rows are dropped and counted.
 */
export function extractItems(rows) {
  const items = [];
  const counts = { user: 0, assistant: 0, tool: 0, advisor: 0, notification: 0, ignored: 0 };
  // A launch acknowledgement is not advice; a consultation that has not answered yet has nothing to show.
  const isAsyncLaunch = (output) => /async agent launched|已启动|has been launched/i.test(String(output ?? ""));
  const pushTool = (row) => {
    const state = row.state && typeof row.state === "object" ? row.state : row;
    const input = state.input ?? row.input ?? {};
    const output = state.output ?? row.output;
    const subagent = String(input?.subagent_type ?? input?.subagentType ?? "");
    const name = String(state.title ?? row.tool?.name ?? row.name ?? row.tool ?? "tool");
    if (ADVISOR_AGENTS.has(subagent)) {
      if (output == null || isAsyncLaunch(output)) return counts.ignored++;
      const item = { kind: "advisor", text: `执行者此前咨询了顾问 ${subagent}，顾问的回复原文如下：\n${tail(output, KEEP.advisor)}` };
      counts.advisor++;
      return items.push(item);
    }
    counts.tool++;
    items.push({ kind: "tool", text: `工具调用 ${name}：输入 ${clip(input, TOOL_INPUT_BYTES)} → 输出 ${clip(output ?? "", TOOL_OUTPUT_BYTES)}` });
  };
  const pushText = (role, text) => {
    if (!text.trim()) return counts.ignored++;
    if (role === "user") {
      counts.user++;
      // The expanded command body is guidance, not something the user typed; keep only its end.
      const at = text.lastIndexOf("<!-- advisor-mode:on -->");
      items.push({ kind: "user", text: at >= 0 ? `…[命令指引正文已省略] ${clip(text.slice(at), 1500)}` : text });
    } else {
      counts.assistant++;
      items.push({ kind: "assistant", text });
    }
  };

  for (const row of rows) {
    if (!row || typeof row !== "object") {
      counts.ignored++;
      continue;
    }
    if (row.synthetic === true) {
      if (row.type === "text" && typeof row.text === "string" && row.text.includes("<task-notification>")) {
        counts.notification++;
        items.push({ kind: "notification", text: `后台通知：\n${clip(row.text, NOTIFICATION_BYTES)}` });
      } else {
        counts.ignored++;
      }
      continue;
    }
    if (row.type === "tool") pushTool(row);
    else if (row.type === "text" && typeof row.text === "string") pushText(typeof row.role === "string" ? row.role : "", row.text);
    else counts.ignored++; // reasoning, step markers, timeline entries and anything unknown
  }
  return { items, counts };
}

export function redactSecrets(text) {
  let count = 0;
  let out = text;
  for (const pattern of SECRET_PATTERNS) {
    out = out.replace(pattern, () => {
      count++;
      return REDACTED;
    });
  }
  return { text: out, count };
}

/**
 * Chooses what fits in the byte budget and renders it in order. The user's own words come
 * first and newest first, and each is trimmed on its own so that a late correction is never
 * dropped merely because an earlier message was long.
 */
function renderExcerpt(items, budget) {
  const byIndex = (kind) => items.map((item, index) => [item, index]).filter(([item]) => item.kind === kind);
  const chosen = new Map(); // index -> text to render
  const spend = (index, text, limit) => {
    if (budget < 48) return false;
    const room = Math.min(limit, budget - 24);
    // With too little room left, leave an item out whole rather than keep a mangled fragment of it.
    const kept = utf8(text) <= room ? text : room < 160 ? null : clip(text, room);
    if (kept === null) return false;
    const cost = utf8(kept) + 24;
    if (cost > budget) return false;
    chosen.set(index, kept);
    budget -= cost;
    return true;
  };

  const users = byIndex("user");
  // The current instruction and the original task matter most, then later corrections beat earlier ones.
  const userOrder = [...new Set([users.at(-1)?.[1], users[0]?.[1], ...users.slice(0, -1).reverse().map(([, index]) => index)].filter((v) => v !== undefined))];
  userOrder.forEach((index, rank) => spend(index, items[index].text, rank === 1 ? KEEP.firstUser : rank === 0 ? KEEP.currentUser : KEEP.user));

  // Earlier advisor replies and notifications carry conclusions the executor may have paraphrased away.
  for (const [kind, limit, most] of [
    ["advisor", KEEP.advisor, KEEP_COUNTS.advisor],
    ["notification", KEEP.notification, KEEP_COUNTS.notification],
  ]) {
    for (const [, index] of byIndex(kind).slice(-most).reverse()) spend(index, items[index].text, limit);
  }

  // Whatever budget is left goes back to the user's own words that had to be trimmed, before the
  // executor's own narration and tool lines get any of it.
  const trimmed = userOrder.filter((index) => chosen.has(index) && chosen.get(index).length < items[index].text.length);
  if (trimmed.length) {
    for (const index of trimmed) {
      if (budget < 256) break;
      const room = budget + utf8(chosen.get(index)) + 24;
      const kept = clip(items[index].text, Math.min(KEEP.user * 4, room - 24));
      if (utf8(kept) + 24 <= room) {
        budget = room - (utf8(kept) + 24);
        chosen.set(index, kept);
      }
    }
  }

  for (const [kind, limit, most] of [
    ["assistant", KEEP.assistant, KEEP_COUNTS.assistant],
    ["tool", TOOL_INPUT_BYTES + TOOL_OUTPUT_BYTES + 80, KEEP_COUNTS.tool],
  ]) {
    for (const [, index] of byIndex(kind).slice(-most).reverse()) spend(index, items[index].text, limit);
  }

  const out = [];
  let omitted = 0;
  items.forEach((item, index) => {
    if (chosen.has(index)) {
      if (omitted) out.push(`…[中间省略 ${omitted} 条]…`);
      omitted = 0;
      out.push(chosen.get(index));
    } else omitted++;
  });
  if (omitted) out.push(`…[省略 ${omitted} 条]…`);
  return { text: out.join("\n\n"), included: chosen.size, omitted: items.length - chosen.size };
}

/** Appends the excerpt to the executor's brief, or returns the brief unchanged with a reason. */
export function buildBriefWithExcerpt({ brief, rows, toolInput, sourceLabel, maxAttachment = MAX_ATTACHMENT_BYTES, maxOutput = MAX_OUTPUT_BYTES }) {
  if (typeof brief !== "string" || brief.includes("advisor-mode:transcript-attached")) return { prompt: brief, attached: false, reason: "already-attached" };
  const { items, counts } = extractItems(rows);
  if (!items.length) return { prompt: brief, attached: false, reason: "no-items", counts };

  let allowance = maxAttachment;
  for (let attempt = 0; attempt < 6; attempt++) {
    const excerpt = renderExcerpt(items, allowance);
    const { text: body, count } = redactSecrets(excerpt.text);
    const header =
      `${ATTACH_MARKER}\n以下是与本次会话真实记录的摘录，由钩子从 ZCode 的会话记录里自动取出并附加（来源：${sourceLabel}），不是执行者写的。` +
      `它经过截断和尽力而为的脱敏，不代表完整对话。\n` +
      `（用户消息共 ${counts.user} 条；摘录含各类条目共 ${excerpt.included + excerpt.omitted} 条，本次收录 ${excerpt.included} 条，省略 ${excerpt.omitted} 条）\n` +
      `<<< 对话记录开始 >>>\n`;
    const footer = "\n<<< 对话记录结束 >>>";
    const prompt = `${brief}\n\n${header}${body}${footer}`;
    const output = JSON.stringify({
      hookSpecificOutput: {
        hookEventName: "PreToolUse",
        updatedInput: { ...toolInput, prompt },
      },
    });
    if (utf8(output) <= maxOutput) {
      return { prompt, attached: true, redactions: count, included: excerpt.included, omitted: excerpt.omitted, outputBytes: utf8(output), attachmentBytes: utf8(header + body + footer), counts };
    }
    allowance = Math.floor(allowance / 2);
    if (allowance < 256) break;
  }
  return { prompt: brief, attached: false, reason: "over-byte-budget", counts };
}

/* ------------------------------------------------------------------ */
/* Event handling                                                      */
/* ------------------------------------------------------------------ */

/**
 * Handles one hook event and returns the protocol object, or {} for "no effect".
 * Exported for the test suite; the CLI wrapper below reads stdin and calls it.
 */
export function runHook({ event, input = {}, env = process.env, data = dataDir(env), home = os.homedir() }) {
  const { flags, source: flagSource } = resolveFlags(env, data, home);
  const enforce = flags.enforce;
  const attach = flags.attach;
  const full = flags.full;

  if (event === "SessionStart") {
    // One line per session even when all settings are off: it tells a hook that never acts apart from a hook that never runs.
    logLine(data, { event, source: input.source, enforce, attach, full, flagSource, node: process.version, pluginDataProvided: Boolean(env.ZCODE_PLUGIN_DATA) });
    if (enforce && input.source === "clear") deleteState(statePath(data, input.session_id));
    return {};
  }
  if (!enforce && !attach && !full) return {};

  const sessionId = input.session_id ?? input.sessionId;
  const file = statePath(data, sessionId);
  const state = loadState(file);
  const tool = String(input.tool_name ?? input.toolName ?? "");
  const toolInput = input.tool_input ?? input.toolInput ?? {};
  const subagent = AGENT_TOOLS.has(tool) ? String(toolInput.subagent_type ?? toolInput.subagentType ?? "") : "";
  const report = (extra) => logLine(data, { event, tool: tool || undefined, ...extra });

  if (event === "PreToolUse") {
    if (!(attach || full) || !ADVISOR_AGENTS.has(subagent)) return {};
    const brief = typeof toolInput.prompt === "string" ? toolInput.prompt : "";
    const wantAttach = attach && !brief.includes("advisor-mode:transcript-attached");
    const wantFull = full && !brief.includes("advisor-mode:full-transcript");
    if (!wantAttach && !wantFull) return {};

    const target = sessionDbFile(env, home);
    let prompt = brief;
    let fullApplied = false;
    let fullReason;
    if (wantFull) {
      if (!sessionId) fullReason = "no-session-id";
      else {
        try {
          fs.accessSync(target.file, fs.constants.R_OK);
        } catch {
          fullReason = "db-unreadable";
        }
        if (!fullReason) {
          const block = buildFullTranscriptBlock(sessionId, target.file);
          const candidate = `${brief}\n\n${block}`;
          const candidateOutput = JSON.stringify({
            hookSpecificOutput: { hookEventName: "PreToolUse", updatedInput: { ...toolInput, prompt: candidate } },
          });
          if (utf8(candidateOutput) <= MAX_OUTPUT_BYTES) {
            prompt = candidate;
            fullApplied = true;
          } else {
            fullReason = "over-byte-budget";
          }
        }
      }
    }

    const baseReport = {
      subagent,
      briefBytes: utf8(brief),
      dbSource: target.source,
      hasSessionId: Boolean(sessionId),
    };
    const fullReport = wantFull ? { fullTranscript: fullApplied, fullReason } : {};

    if (!wantAttach) {
      report({ ...baseReport, ...fullReport });
      if (!fullApplied) return {};
      return {
        hookSpecificOutput: {
          hookEventName: "PreToolUse",
          updatedInput: { ...toolInput, prompt },
        },
      };
    }

    const started = performance.now();
    const session = readSessionRows(sessionId, target.file);
    const sessionReport = {
      ...baseReport,
      sessionReason: session.ok ? undefined : session.reason,
      sessionStage: session.ok ? undefined : session.stage,
      sessionErrorCode: session.ok ? undefined : session.errorCode,
      sessionMs: Math.round(performance.now() - started),
      schemaMigration: session.ok ? session.migration : undefined,
      userMessages: session.ok ? session.userMessages : undefined,
      recentRows: session.ok ? session.recentRows : undefined,
      notifications: session.ok ? session.notifications : undefined,
      ...fullReport,
    };
    if (!session.ok) {
      report(sessionReport);
      if (!fullApplied) return {};
      return {
        hookSpecificOutput: {
          hookEventName: "PreToolUse",
          updatedInput: { ...toolInput, prompt },
        },
      };
    }

    const result = buildBriefWithExcerpt({ brief: prompt, rows: session.rows, toolInput, sourceLabel: "ZCode 会话数据库" });
    report({
      ...sessionReport,
      attached: result.attached,
      reason: result.reason,
      attachmentBytes: result.attachmentBytes,
      outputBytes: result.outputBytes,
      redactions: result.redactions,
      included: result.included,
      omitted: result.omitted,
      counts: result.counts,
    });
    if (!result.attached) {
      if (!fullApplied) return {};
      return {
        hookSpecificOutput: {
          hookEventName: "PreToolUse",
          updatedInput: { ...toolInput, prompt },
        },
      };
    }
    return {
      hookSpecificOutput: {
        hookEventName: "PreToolUse",
        updatedInput: { ...toolInput, prompt: result.prompt },
      },
    };
  }

  if (!enforce) return {};

  if (event === "UserPromptSubmit") {
    const prompt = typeof input.prompt === "string" ? input.prompt : "";
    const fromPrompt = detectOn(prompt, ON_NAMES, OFF_NAMES);
    // The mode is per message: only the prompt that runs the command turns it on.
    const on = fromPrompt === true;
    state.on = on;
    freshTurn(state);
    saveState(file, state);
    report({
      promptKind: fromPrompt === null ? "none" : fromPrompt ? "on" : "off",
      promptBytes: utf8(prompt),
      slashCommand: /^\s*\//.test(prompt),
      expandedCommand: prompt.includes("Run custom command"),
    });
    if (!on) return {};
    return { hookSpecificOutput: { hookEventName: "UserPromptSubmit", additionalContext: ON_REMINDER } };
  }

  if (event === "PostToolUse") {
    if (state.on !== true) return {};
    state.seq = (Number(state.seq) || 0) + 1;
    if (EDIT_TOOLS.has(tool)) state.lastEditSeq = state.seq;
    if (subagent && ADVISOR_AGENTS.has(subagent)) state.lastConsultSeq = state.seq;
    saveState(file, state);
    report({ subagent: subagent || undefined });
    return {};
  }

  if (event === "Stop") {
    if (state.on !== true) return {};
    const edited = (Number(state.lastEditSeq) || 0) > 0;
    const consultedAfterEdit = (Number(state.lastConsultSeq) || 0) >= (Number(state.lastEditSeq) || 0);
    const mustBlock = edited && !consultedAfterEdit && (Number(state.blocks) || 0) < MAX_BLOCKS_PER_TURN;
    if (!mustBlock) {
      report({ result: edited ? "pass" : "no-edits" });
      return {};
    }
    state.blocks = (Number(state.blocks) || 0) + 1;
    saveState(file, state);
    report({ result: "block" });
    return { decision: "block", reason: BLOCK_REASON };
  }

  return {};
}

async function readStdin() {
  if (process.stdin.isTTY) return "";
  process.stdin.setEncoding("utf8");
  let raw = "";
  for await (const chunk of process.stdin) raw += chunk;
  return raw;
}

const isDirectRun = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isDirectRun) {
  let result = {};
  try {
    const raw = await readStdin();
    let input = {};
    if (raw.trim()) {
      try {
        input = JSON.parse(raw);
      } catch {
        input = {};
      }
    }
    if (!input || typeof input !== "object") input = {};
    result = runHook({ event: process.argv[2] || "", input });
  } catch (err) {
    process.stderr.write(`[advisor-mode] hook error: ${err?.stack ?? err}\n`);
    result = {};
  }
  if (result && Object.keys(result).length > 0) process.stdout.write(JSON.stringify(result));
  process.exit(0);
}
