'use strict';

const { run, get } = require('./db');
const { penaltyMinutes } = require('./moderation');

function check({ sessionKey, ip } = {}) {
  const keys = [];
  if (typeof sessionKey === 'string' && sessionKey) keys.push('s:' + sessionKey);
  if (typeof ip === 'string' && ip) keys.push('ip:' + ip);

  const now = Date.now();
  let banned = false;
  let until = 0;

  for (const key of keys) {
    const row = get('SELECT until FROM bans WHERE key = ?', [key]);
    if (row && Number(row.until) > until) {
      until = Number(row.until);
      if (until > now) banned = true;
    }
  }

  if (until <= now) {
    banned = false;
    until = 0;
  }

  return { banned, until };
}

function apply(sessionKey, ip) {
  const now = Date.now();
  const existing = get('SELECT count FROM bans WHERE key = ?', ['s:' + sessionKey]);
  const count = existing && Number.isFinite(Number(existing.count)) ? Number(existing.count) : 0;
  const minutes = penaltyMinutes(count);
  const until = now + minutes * 60000;

  run(
    `INSERT INTO bans (key, until, count, updated_at) VALUES (?, ?, ?, ?)
     ON CONFLICT(key) DO UPDATE SET until = excluded.until, count = excluded.count, updated_at = excluded.updated_at`,
    ['s:' + sessionKey, until, count + 1, now]
  );
  run(
    `INSERT INTO bans (key, until, count, updated_at) VALUES (?, ?, ?, ?)
     ON CONFLICT(key) DO UPDATE SET until = excluded.until, count = excluded.count, updated_at = excluded.updated_at`,
    ['ip:' + ip, until, 0, now]
  );

  return { minutes, until };
}


function applyFlat(sessionKey, ip, minutes, kind) {
  const now = Date.now();
  const requested = Number(minutes);
  const flatMinutes = Number.isFinite(requested) && requested > 0 ? Math.floor(requested) : 5;
  const until = now + flatMinutes * 60000;

  const existing = get('SELECT count FROM bans WHERE key = ?', ['s:' + sessionKey]);
  const count = existing && Number.isFinite(Number(existing.count)) ? Number(existing.count) : 0;

  run(
    `INSERT INTO bans (key, until, count, updated_at) VALUES (?, ?, ?, ?)
     ON CONFLICT(key) DO UPDATE SET until = excluded.until, count = excluded.count, updated_at = excluded.updated_at`,
    ['s:' + sessionKey, until, count, now]
  );
  run(
    `INSERT INTO bans (key, until, count, updated_at) VALUES (?, ?, ?, ?)
     ON CONFLICT(key) DO UPDATE SET until = excluded.until, count = excluded.count, updated_at = excluded.updated_at`,
    ['ip:' + ip, until, 0, now]
  );

  return { minutes: flatMinutes, until };
}

function applyFlatSeconds(sessionKey, ip, seconds, kind) {
  const now = Date.now();
  const requested = Number(seconds);
  const flatSeconds = Number.isFinite(requested) && requested > 0 ? Math.floor(requested) : 5;
  const until = now + flatSeconds * 1000;

  const existing = get('SELECT count FROM bans WHERE key = ?', ['s:' + sessionKey]);
  const count = existing && Number.isFinite(Number(existing.count)) ? Number(existing.count) : 0;

  run(
    `INSERT INTO bans (key, until, count, updated_at) VALUES (?, ?, ?, ?)
     ON CONFLICT(key) DO UPDATE SET until = excluded.until, count = excluded.count, updated_at = excluded.updated_at`,
    ['s:' + sessionKey, until, count, now]
  );
  run(
    `INSERT INTO bans (key, until, count, updated_at) VALUES (?, ?, ?, ?)
     ON CONFLICT(key) DO UPDATE SET until = excluded.until, count = excluded.count, updated_at = excluded.updated_at`,
    ['ip:' + ip, until, 0, now]
  );

  return { seconds: flatSeconds, until };
}

module.exports = { check, apply, applyFlat, applyFlatSeconds };
