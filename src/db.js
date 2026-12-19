'use strict';

const { DatabaseSync } = require('node:sqlite');
const fs = require('node:fs');
const path = require('node:path');

const dataDir = path.join(__dirname, '..', 'data');
fs.mkdirSync(dataDir, { recursive: true });

const db = new DatabaseSync(path.join(dataDir, 'bs.db'));

db.exec(`
  PRAGMA journal_mode = WAL;

  CREATE TABLE IF NOT EXISTS bans (
    key TEXT PRIMARY KEY,
    until INTEGER NOT NULL,
    count INTEGER DEFAULT 0,
    updated_at INTEGER
  );

  CREATE TABLE IF NOT EXISTS reports (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    session_key TEXT,
    reason TEXT,
    created_at INTEGER
  );

  CREATE TABLE IF NOT EXISTS feedback (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT,
    email TEXT,
    message TEXT NOT NULL,
    created_at INTEGER
  );

  CREATE TABLE IF NOT EXISTS stats (
    key TEXT PRIMARY KEY,
    value INTEGER NOT NULL DEFAULT 0
  );

  CREATE TABLE IF NOT EXISTS sessions (
    session_key TEXT PRIMARY KEY,
    first_seen INTEGER,
    last_seen INTEGER,
    msg_count INTEGER DEFAULT 0,
    call_seconds INTEGER DEFAULT 0
  );
`);

function run(sql, params = []) {
  return db.prepare(sql).run(...params);
}

function get(sql, params = []) {
  return db.prepare(sql).get(...params);
}

function all(sql, params = []) {
  return db.prepare(sql).all(...params);
}

function bumpStat(key, by = 1) {
  try {
    const raw = by === undefined || by === null ? 1 : by;
    const n = Math.floor(Number(raw));
    const inc = Number.isFinite(n) && n > 0 ? n : 0;
    if (inc <= 0) return;
    run(
      `INSERT INTO stats (key, value) VALUES (?, ?)
       ON CONFLICT(key) DO UPDATE SET value = value + excluded.value`,
      [key, inc]
    );
  } catch (e) {}
}

function getStat(key) {
  try {
    const row = get('SELECT value FROM stats WHERE key = ?', [key]);
    const n = row ? Number(row.value) : 0;
    return Number.isFinite(n) ? n : 0;
  } catch (e) {
    return 0;
  }
}

function upsertSession(sessionKey, deltas = {}) {
  try {
    if (typeof sessionKey !== 'string' || !sessionKey) return { inserted: false };
    const now = Date.now();
    const msgDelta = Math.max(0, Math.floor(Number(deltas.msgDelta) || 0));
    const callSecondsDelta = Math.max(0, Math.floor(Number(deltas.callSecondsDelta) || 0));
    const existing = get('SELECT session_key FROM sessions WHERE session_key = ?', [sessionKey]);
    run(
      `INSERT INTO sessions (session_key, first_seen, last_seen, msg_count, call_seconds)
       VALUES (?, ?, ?, ?, ?)
       ON CONFLICT(session_key) DO UPDATE SET
         last_seen = excluded.last_seen,
         msg_count = msg_count + excluded.msg_count,
         call_seconds = call_seconds + excluded.call_seconds`,
      [sessionKey, now, now, msgDelta, callSecondsDelta]
    );
    return { inserted: !existing };
  } catch (e) {
    return { inserted: false };
  }
}

function getStats() {
  return {
    sessions: getStat('total_sessions'),
    pairs: getStat('total_pairs'),
    messages: getStat('total_messages'),
    calls: getStat('total_calls'),
    voiceMinutes: Math.round((getStat('total_voice_seconds') / 60) * 10) / 10,
    reports: getStat('total_reports'),
  };
}

module.exports = { db, run, get, all, bumpStat, getStat, getStats, upsertSession };
