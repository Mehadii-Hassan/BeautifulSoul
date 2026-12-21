'use strict';

const crypto = require('node:crypto');
const moderation = require('./moderation');
const bans = require('./bans');
const { run, get, bumpStat, upsertSession } = require('./db');

const MAX_MSG_LEN = 1000;
const MAX_REPORT_LEN = 300;
const MAX_SIGNAL_LEN = 32768;
const MAX_REPLY_TEXT_LEN = 200;
const MAX_REACT_MSG_ID_LEN = 64;
const MSG_ID_PATTERN = /^[0-9a-f]{1,64}$/;
const REACTIONS = new Set(['👍', '❤️', '😂', '😮', '😢', '🙏']);

const REPORT_DEFAULT_REASON = 'Abusive language';
const REPORT_BAN_SECONDS = 5;
const REPORT_BAN_NOTICE = 'Someone reported you — you are blocked for 5 seconds';
const REPORT_ACK_NOTICE = 'Report submitted — saved for review';

// Abuse strikes reuse the bans table count column for key s:<sessionKey>.
// 1st offense: count=1, until unchanged/0 (NOT banned). 2nd+: flat 1h ban
// mirrored onto the ip key like bans.applyFlat.
function recordAbuseStrike(sessionKey, ip) {
  const now = Date.now();
  const key = 's:' + sessionKey;
  const existing = get('SELECT count FROM bans WHERE key = ?', [key]);
  const prev = existing && Number.isFinite(Number(existing.count)) ? Number(existing.count) : 0;
  const count = prev + 1;
  if (count === 1) {
    if (existing) {
      run('UPDATE bans SET count = ?, updated_at = ? WHERE key = ?', [count, now, key]);
    } else {
      run('INSERT INTO bans (key, until, count, updated_at) VALUES (?, 0, ?, ?)', [key, count, now]);
    }
    return { count, banned: false, until: 0 };
  }
  const until = now + moderation.ABUSE_BAN_MINUTES * 60 * 1000;
  const upsert =
    'INSERT INTO bans (key, until, count, updated_at) VALUES (?, ?, ?, ?) ON CONFLICT(key) DO UPDATE SET until = excluded.until, count = excluded.count, updated_at = excluded.updated_at';
  run(upsert, [key, until, count, now]);
  run(upsert, ['ip:' + ip, until, 0, now]);
  return { count, banned: true, until };
}

function createPairNamespace(io) {
  const waitingQueue = [];
  const pairs = new Map();
  const roomOf = new Map();
  const reactionsByRoom = new Map();

  function emitOnline() {
    io.emit('online', { count: io.engine.clientsCount });
  }

  function liveSocket(socketId) {
    return io.sockets.sockets.get(socketId) || null;
  }

  function removeFromQueue(socketId) {
    const idx = waitingQueue.findIndex((w) => w.socketId === socketId);
    if (idx !== -1) waitingQueue.splice(idx, 1);
    return idx !== -1;
  }

  function popMatching(excludeSocketId, want, selfGender) {
    let i = 0;
    while (i < waitingQueue.length) {
      const entry = waitingQueue[i];
      if (entry.socketId === excludeSocketId || entry.want !== selfGender) {
        i += 1;
        continue;
      }
      waitingQueue.splice(i, 1);
      const sock = liveSocket(entry.socketId);
      if (!sock) continue;
      if (sock.data.gender !== want) {
        waitingQueue.splice(i, 0, entry);
        i += 1;
        continue;
      }
      return entry.socketId;
    }
    return null;
  }

  function settleCallSeconds(pair) {
    if (!pair || !pair.callStartAt) return;
    const startedAt = pair.callStartAt;
    pair.callStartAt = null;
    try {
      const seconds = Math.max(0, Math.floor((Date.now() - startedAt) / 1000));
      bumpStat('total_calls');
      bumpStat('total_voice_seconds', seconds);
      for (const sid of [pair.a, pair.b]) {
        const sock = liveSocket(sid);
        if (sock) upsertSession(sock.data.sessionKey, { callSecondsDelta: seconds });
      }
    } catch (e) {}
  }

  function reactionView(msgReactions, sessionKey) {
    const reactions = {};
    let mine = null;
    if (msgReactions) {
      for (const [key, emoji] of msgReactions) {
        reactions[emoji] = (reactions[emoji] || 0) + 1;
        if (key === sessionKey) mine = emoji;
      }
    }
    return { reactions, mine };
  }

  function closePair(roomId) {
    const pair = pairs.get(roomId);
    if (!pair) return;
    settleCallSeconds(pair);
    for (const sid of [pair.a, pair.b]) {
      roomOf.delete(sid);
      const sock = liveSocket(sid);
      if (sock) sock.leave(roomId);
    }
    pairs.delete(roomId);
    reactionsByRoom.delete(roomId);
    emitOnline();
  }

  io.on('connection', (socket) => {
    try {
      const created = upsertSession(socket.data.sessionKey);
      if (created && created.inserted) bumpStat('total_sessions');
    } catch (e) {}
    emitOnline();

    socket.on('find', (payload) => {
      const body = payload || {};
      const want = body.want;
      const self = body.self;
      if ((want !== 'male' && want !== 'female') || (self !== 'male' && self !== 'female')) return;
      socket.data.gender = self;
      const { sessionKey, ip } = socket.data;
      const ban = bans.check({ sessionKey, ip });
      if (ban.banned) {
        socket.emit('banned', {
          until: ban.until,
          notice: 'You are temporarily blocked due to abusive language or a report',
        });
        return;
      }
      if (roomOf.has(socket.id) || removeFromQueue(socket.id)) return;

      const partnerId = popMatching(socket.id, want, socket.data.gender);
      if (partnerId) {
        const partner = liveSocket(partnerId);
        if (!partner) {
          waitingQueue.push({ socketId: socket.id, joinedAt: Date.now(), want });
          socket.emit('searching', { position: waitingQueue.length });
          return;
        }
        const roomId = 'p_' + crypto.randomBytes(8).toString('hex');
        socket.join(roomId);
        partner.join(roomId);
        pairs.set(roomId, { a: socket.id, b: partnerId, msgCount: 0 });
        roomOf.set(socket.id, roomId);
        roomOf.set(partnerId, roomId);
        bumpStat('total_pairs');
        socket.emit('paired', { roomId });
        partner.emit('paired', { roomId });
        emitOnline();
      } else {
        waitingQueue.push({ socketId: socket.id, joinedAt: Date.now(), want });
        socket.emit('searching', { position: waitingQueue.length });
      }
    });

    socket.on('cancel-find', () => {
      removeFromQueue(socket.id);
    });

    socket.on('skip', (payload) => {
      const roomId = payload && payload.roomId;
      if (typeof roomId !== 'string') return;
      const pair = pairs.get(roomId);
      if (!pair || (pair.a !== socket.id && pair.b !== socket.id)) return;

      const partnerId = pair.a === socket.id ? pair.b : pair.a;
      const partner = liveSocket(partnerId);
      if (partner) partner.emit('partner-left', { roomId, reason: 'left' });
      closePair(roomId);
    });

    socket.on('msg', (payload) => {
      const body = payload || {};
      const roomId = body.roomId;
      const text = body.text;
      if (typeof roomId !== 'string' || typeof text !== 'string' || text.length < 1 || text.length > MAX_MSG_LEN) return;
      const { sessionKey, ip } = socket.data;

      // Ban-active check first: while banned, block ALL send attempts.
      const activeBan = bans.check({ sessionKey, ip });
      if (activeBan.banned) {
        socket.emit('banned', {
          until: activeBan.until,
          notice: moderation.NOTICE_BAN_ACTIVE,
        });
        return;
      }

      const pair = pairs.get(roomId);
      if (!pair || (pair.a !== socket.id && pair.b !== socket.id)) return;

      // Then abuse -> contact -> marketing -> relay. First match wins.

      const check = moderation.checkAbuse(text);
      if (check.abuse) {
        const strike = recordAbuseStrike(sessionKey, ip);
        if (strike.banned) {
          socket.emit('banned', {
            until: strike.until,
            minutes: moderation.ABUSE_BAN_MINUTES,
            notice: moderation.NOTICE_ABUSE_BAN,
          });
          const partnerId = pair.a === socket.id ? pair.b : pair.a;
          const partner = liveSocket(partnerId);
          if (partner) partner.emit('partner-left', { roomId, reason: 'left' });
          closePair(roomId);
        } else {
          socket.emit('msg-blocked', { notice: moderation.NOTICE_ABUSE_WARN });
        }
        return;
      }

      const contact = moderation.checkContact(text);
      if (contact.contact) {
        socket.emit('msg-blocked', { notice: moderation.NOTICE_CONTACT });
        return;
      }

      const marketing = moderation.checkMarketing(text);
      if (marketing.marketing) {
        socket.emit('msg-blocked', { notice: moderation.NOTICE_MARKETING });
        return;
      }

      const id = typeof body.id === 'string' && MSG_ID_PATTERN.test(body.id) ? body.id : crypto.randomBytes(6).toString('hex');
      let replyTo = null;
      if (body.replyTo !== null && typeof body.replyTo === 'object' && !Array.isArray(body.replyTo)) {
        const rt = body.replyTo;
        if (typeof rt.id === 'string' && rt.id.length >= 1 && rt.id.length <= MAX_REACT_MSG_ID_LEN && typeof rt.text === 'string') {
          replyTo = { id: rt.id, text: rt.text.slice(0, MAX_REPLY_TEXT_LEN) };
        }
      }
      const partnerId = pair.a === socket.id ? pair.b : pair.a;
      const partner = liveSocket(partnerId);
      if (partner) {
        pair.msgCount += 1;
        bumpStat('total_messages');
        upsertSession(socket.data.sessionKey, { msgDelta: 1 });
        const msgPayload = { roomId, text, at: Date.now(), id };
        if (replyTo) msgPayload.replyTo = replyTo;
        partner.emit('msg', msgPayload);
        socket.emit('msg-sent', { id });
      }
    });

    socket.on('msg-seen', (payload) => {
      const body = payload || {};
      const roomId = body.roomId;
      const id = body.id;
      if (typeof roomId !== 'string' || typeof id !== 'string' || !id || id.length > 64) return;
      const pair = pairs.get(roomId);
      if (!pair || (pair.a !== socket.id && pair.b !== socket.id)) return;
      const partnerId = pair.a === socket.id ? pair.b : pair.a;
      const partner = liveSocket(partnerId);
      if (partner) partner.emit('msg-seen', { id });
    });

    socket.on('react', (payload) => {
      const body = payload || {};
      const roomId = body.roomId;
      const msgId = body.msgId;
      const emoji = body.emoji;
      if (typeof roomId !== 'string' || typeof msgId !== 'string' || msgId.length < 1 || msgId.length > MAX_REACT_MSG_ID_LEN) return;
      if (emoji !== null && !REACTIONS.has(emoji)) return;
      const pair = pairs.get(roomId);
      if (!pair || (pair.a !== socket.id && pair.b !== socket.id)) return;

      let roomReactions = reactionsByRoom.get(roomId);
      if (emoji === null) {
        if (roomReactions) {
          const msgReactions = roomReactions.get(msgId);
          if (msgReactions) {
            msgReactions.delete(socket.data.sessionKey);
            if (msgReactions.size === 0) roomReactions.delete(msgId);
            if (roomReactions.size === 0) reactionsByRoom.delete(roomId);
          }
        }
      } else {
        if (!roomReactions) {
          roomReactions = new Map();
          reactionsByRoom.set(roomId, roomReactions);
        }
        let msgReactions = roomReactions.get(msgId);
        if (!msgReactions) {
          msgReactions = new Map();
          roomReactions.set(msgId, msgReactions);
        }
        msgReactions.set(socket.data.sessionKey, emoji);
      }

      const current = reactionsByRoom.get(roomId);
      const msgReactions = current ? current.get(msgId) : null;
      for (const sid of [pair.a, pair.b]) {
        const sock = liveSocket(sid);
        if (!sock) continue;
        const view = reactionView(msgReactions, sock.data.sessionKey);
        sock.emit('reaction', { roomId, msgId, reactions: view.reactions, mine: view.mine });
      }
    });

    socket.on('typing', (payload) => {
      const body = payload || {};
      const roomId = body.roomId;
      if (typeof roomId !== 'string') return;
      const pair = pairs.get(roomId);
      if (!pair || (pair.a !== socket.id && pair.b !== socket.id)) return;
      const partnerId = pair.a === socket.id ? pair.b : pair.a;
      const partner = liveSocket(partnerId);
      if (partner) partner.emit('typing', { roomId, on: !!body.on });
    });

    socket.on('voice-request', (payload) => {
      const roomId = payload && payload.roomId;
      if (typeof roomId !== 'string') return;
      const pair = pairs.get(roomId);
      if (!pair || (pair.a !== socket.id && pair.b !== socket.id)) return;
      if (!pair.msgCount || pair.msgCount < 10) {
        socket.emit('voice-restricted', { message: "You can't call the BeautifulSoul untill 10 message" });
        return;
      }
      const partnerId = pair.a === socket.id ? pair.b : pair.a;
      const partner = liveSocket(partnerId);
      if (partner) partner.emit('voice-request', { roomId });
    });

    socket.on('voice-accept', (payload) => {
      const roomId = payload && payload.roomId;
      if (typeof roomId !== 'string') return;
      const pair = pairs.get(roomId);
      if (!pair || (pair.a !== socket.id && pair.b !== socket.id)) return;
      const partnerId = pair.a === socket.id ? pair.b : pair.a;
      const partner = liveSocket(partnerId);
      if (partner) {
        partner.emit('voice-accepted', { roomId });
        if (!pair.callStartAt) pair.callStartAt = Date.now();
      }
    });

    socket.on('voice-decline', (payload) => {
      const roomId = payload && payload.roomId;
      if (typeof roomId !== 'string') return;
      const pair = pairs.get(roomId);
      if (!pair || (pair.a !== socket.id && pair.b !== socket.id)) return;
      const partnerId = pair.a === socket.id ? pair.b : pair.a;
      const partner = liveSocket(partnerId);
      if (partner) partner.emit('voice-declined', { roomId });
    });

    socket.on('voice-end', (payload) => {
      const roomId = payload && payload.roomId;
      if (typeof roomId !== 'string') return;
      const pair = pairs.get(roomId);
      if (!pair || (pair.a !== socket.id && pair.b !== socket.id)) return;
      const partnerId = pair.a === socket.id ? pair.b : pair.a;
      const partner = liveSocket(partnerId);
      settleCallSeconds(pair);
      if (partner) partner.emit('voice-ended', { roomId });
    });

    socket.on('rtc-signal', (payload) => {
      const body = payload || {};
      const roomId = body.roomId;
      const data = body.data;
      if (typeof roomId !== 'string') return;
      if (data === null || data === undefined || typeof data !== 'object') return;
      if (JSON.stringify(data).length > MAX_SIGNAL_LEN) return;
      const pair = pairs.get(roomId);
      if (!pair || (pair.a !== socket.id && pair.b !== socket.id)) return;
      const partnerId = pair.a === socket.id ? pair.b : pair.a;
      const partner = liveSocket(partnerId);
      if (partner) partner.emit('rtc-signal', { roomId, data });
    });

    socket.on('report', (payload, ack) => {
      const body = payload || {};
      const roomId = body.roomId;
      if (typeof roomId !== 'string') return;
      const pair = pairs.get(roomId);
      if (!pair || (pair.a !== socket.id && pair.b !== socket.id)) return;

      let reason = typeof body.reason === 'string' ? body.reason.trim() : '';
      if (reason.length < 1) reason = REPORT_DEFAULT_REASON;
      if (reason.length > MAX_REPORT_LEN) return;

      bumpStat('total_reports');

      const partnerId = pair.a === socket.id ? pair.b : pair.a;
      const partner = liveSocket(partnerId);

      if (!partner) {
        run('INSERT INTO reports (session_key, reason, created_at) VALUES (?, ?, ?)', [
          socket.data.sessionKey,
          reason,
          Date.now(),
        ]);
        closePair(roomId);
        if (typeof ack === 'function') ack({ ok: true, notice: REPORT_ACK_NOTICE });
        return;
      }

      run('INSERT INTO reports (session_key, reason, created_at) VALUES (?, ?, ?)', [
        socket.data.sessionKey,
        reason + ' | against: ' + partner.data.sessionKey,
        Date.now(),
      ]);

      const { seconds, until } = bans.applyFlatSeconds(partner.data.sessionKey, partner.data.ip, REPORT_BAN_SECONDS, 'report');

      partner.emit('banned', { until, seconds, notice: REPORT_BAN_NOTICE });
      closePair(roomId);
      partner.emit('partner-left', { roomId, reason: 'left' });

      if (typeof ack === 'function') ack({ ok: true, notice: REPORT_ACK_NOTICE });
    });

    socket.on('disconnect', () => {
      removeFromQueue(socket.id);
      const roomId = roomOf.get(socket.id);
      if (roomId) {
        const pair = pairs.get(roomId);
        if (pair) {
          const partnerId = pair.a === socket.id ? pair.b : pair.a;
          const partner = liveSocket(partnerId);
          if (partner) partner.emit('partner-left', { roomId, reason: 'connection' });
        }
        closePair(roomId);
      }
      emitOnline();
    });
  });

  return {
    getActivePairs: () => pairs.size,
  };
}

module.exports = { createPairNamespace };
