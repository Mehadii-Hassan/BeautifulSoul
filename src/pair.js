'use strict';

const crypto = require('node:crypto');
const moderation = require('./moderation');
const bans = require('./bans');
const { run, bumpStat, upsertSession } = require('./db');

const MAX_MSG_LEN = 1000;
const MAX_REPORT_LEN = 300;
const MAX_SIGNAL_LEN = 32768;

const REPORT_DEFAULT_REASON = 'Abusive language';
const REPORT_BAN_SECONDS = 5;
const REPORT_BAN_NOTICE = 'Someone reported you — you are blocked for 5 seconds';
const REPORT_ACK_NOTICE = 'Report submitted — saved for review';

function createPairNamespace(io) {
  const waitingQueue = [];
  const pairs = new Map();
  const roomOf = new Map();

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
        pairs.set(roomId, { a: socket.id, b: partnerId });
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
      if (partner) partner.emit('partner-left', { roomId });
      closePair(roomId);
    });

    socket.on('msg', (payload) => {
      const body = payload || {};
      const roomId = body.roomId;
      const text = body.text;
      if (typeof roomId !== 'string' || typeof text !== 'string' || text.length < 1 || text.length > MAX_MSG_LEN) return;
      const pair = pairs.get(roomId);
      if (!pair || (pair.a !== socket.id && pair.b !== socket.id)) return;

      const check = moderation.checkAbuse(text);
      if (check.abuse) {
        const { sessionKey, ip } = socket.data;
        const { minutes, until } = bans.apply(sessionKey, ip);
        socket.emit('banned', {
          until,
          minutes,
          notice: `You are blocked for ${minutes} minutes due to abusive language. Penalties increase with each offense.`,
        });
        const partnerId = pair.a === socket.id ? pair.b : pair.a;
        const partner = liveSocket(partnerId);
        if (partner) partner.emit('partner-left', { roomId });
        closePair(roomId);
        return;
      }

      const partnerId = pair.a === socket.id ? pair.b : pair.a;
      const partner = liveSocket(partnerId);
      if (partner) {
        bumpStat('total_messages');
        upsertSession(socket.data.sessionKey, { msgDelta: 1 });
        partner.emit('msg', { roomId, text, at: Date.now() });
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
      partner.emit('partner-left', { roomId });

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
          if (partner) partner.emit('partner-left', { roomId });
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
