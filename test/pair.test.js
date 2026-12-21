'use strict';

const fs = require('fs');
const path = require('path');

let passCount = 0;
let failCount = 0;
const failed = [];

function report(name, ok, detail) {
  if (ok) passCount += 1;
  else {
    failCount += 1;
    failed.push(name + (detail ? ' -> ' + detail : ''));
  }
  console.log((ok ? 'PASS' : 'FAIL') + '  ' + name + (ok ? '' : '  [' + (detail || '') + ']'));
}

function assertCond(name, ok, detail) {
  report(name, ok, detail || '');
}

function assertEq(name, actual, expected) {
  const a = JSON.stringify(actual);
  const e = JSON.stringify(expected);
  report(name, a === e, 'expected ' + e + ', got ' + a);
}

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

function rmDbFiles() {
  const dataDir = path.join(__dirname, '..', 'data');
  for (const f of ['bs.db', 'bs.db-wal', 'bs.db-shm']) {
    try {
      fs.rmSync(path.join(dataDir, f), { force: true });
    } catch (e) {
      /* ignore */
    }
  }
}

async function main() {
  const { io: SocketIOClient } = require('socket.io-client');

  rmDbFiles();
  const { spawn } = require('node:child_process');
  const server = spawn(process.execPath, ['server.js'], {
    cwd: path.join(__dirname, '..'),
    env: Object.assign({}, process.env, { PORT: '3999' }),
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let serverLog = '';
  server.stdout.on('data', (d) => { serverLog += d; });
  server.stderr.on('data', (d) => { serverLog += d; });

  async function waitReady() {
    for (let i = 0; i < 50; i++) {
      try {
        const res = await fetch('http://localhost:3999/api/health');
        if (res.ok) {
          const body = await res.json();
          assertEq('GET /api/health', body, { ok: true, name: 'Beautiful Soul' });
          return;
        }
      } catch (e) {
        /* retry */
      }
      await sleep(100);
    }
    throw new Error('server did not become ready on port 3999. server log: ' + serverLog.slice(-400));
  }

  function connectClient(sessionKey, ip) {
    return new Promise((resolve, reject) => {
      const sock = SocketIOClient('http://localhost:3999', {
        auth: { sessionKey },
        extraHeaders: { 'x-forwarded-for': ip },
        transports: ['websocket'],
        reconnection: false,
        timeout: 3000,
      });
      sock.on('connect', () => resolve(sock));
      sock.on('connect_error', (err) => reject(new Error('connect_error: ' + err.message)));
    });
  }

  function waitFor(sock, event, timeout = 3000, predicate = null) {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        sock.off(event, handler);
        reject(new Error('timeout waiting for "' + event + '" on ' + (sock.sessionKeyLabel || 'client')));
      }, timeout);
      const handler = (data) => {
        if (predicate && !predicate(data)) return;
        clearTimeout(timer);
        sock.off(event, handler);
        resolve(data);
      };
      sock.on(event, handler);
    });
  }

  await waitReady();

  const wordsPath = path.join(__dirname, '..', 'data', 'abuse-words.txt');
  const abuseWord = fs
    .readFileSync(wordsPath, 'utf8')
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l && !l.startsWith('#'))[0]
    .toLowerCase();
  assertCond('abuse-words.txt: picked test word', typeof abuseWord === 'string' && abuseWord.length > 0, abuseWord);

  // (1) pairing A+B
  const A = await connectClient('sessA1234', '10.0.0.1');
  A.sessionKeyLabel = 'A';
  const B = await connectClient('sessB5678', '10.0.0.2');
  B.sessionKeyLabel = 'B';
  const searchingP = waitFor(A, 'searching');
  A.emit('find', { self: 'male', want: 'female' });
  const searching = await searchingP;
  assertCond('1. A find -> searching with position', searching && typeof searching.position === 'number', JSON.stringify(searching));

  const pairA = waitFor(A, 'paired');
  const pairB = waitFor(B, 'paired');
  B.emit('find', { self: 'female', want: 'male' });
  const [pA, pB] = await Promise.all([pairA, pairB]);
  assertCond('1. both paired with same roomId', pA && pB && pA.roomId === pB.roomId && typeof pA.roomId === 'string', 'A=' + JSON.stringify(pA) + ' B=' + JSON.stringify(pB));
  const roomId = pA.roomId;

  // (2) msg relay
  const msgP = waitFor(B, 'msg');
  A.emit('msg', { roomId, text: 'hi' });
  const msg = await msgP;
  assertCond('2. B receives msg from A', msg && msg.roomId === roomId && msg.text === 'hi' && typeof msg.at === 'number', JSON.stringify(msg));

  // (3) typing relay both ways
  const typingB = waitFor(B, 'typing');
  A.emit('typing', { roomId, on: true });
  const tB = await typingB;
  assertCond('3a. typing A->B relayed', tB && tB.roomId === roomId && tB.on === true, JSON.stringify(tB));
  const typingA = waitFor(A, 'typing');
  B.emit('typing', { roomId, on: false });
  const tA = await typingA;
  assertCond('3b. typing B->A relayed', tA && tA.roomId === roomId && tA.on === false, JSON.stringify(tA));

  // (2b) msg relay is partner-only: B receives the same id A generated, A gets no echo
  const msgEchoBP = waitFor(B, 'msg');
  let senderEchoSeen = false;
  const echoHandler = () => { senderEchoSeen = true; };
  A.on('msg', echoHandler);
  A.emit('msg', { roomId, text: 'id check', id: 'feedface1234' });
  const idMsgB = await msgEchoBP;
  assertCond(
    '2b. partner receives msg payload with the same id the sender generated',
    idMsgB && idMsgB.id === 'feedface1234' && idMsgB.text === 'id check' && idMsgB.roomId === roomId,
    'B=' + JSON.stringify(idMsgB)
  );
  await sleep(400);
  A.off('msg', echoHandler);
  assertCond('2b-e. sender does NOT receive own msg echo within 400ms', !senderEchoSeen, 'seen=' + senderEchoSeen);

  const providedP = waitFor(B, 'msg');
  A.emit('msg', { roomId, text: 'provided id', id: 'deadbeef1234' });
  const providedMsg = await providedP;
  assertCond(
    '2c. provided valid msg id relayed as-is',
    providedMsg && providedMsg.id === 'deadbeef1234' && providedMsg.text === 'provided id',
    JSON.stringify(providedMsg)
  );

  // (2g) sender-only delivery ack: A gets msg-sent {id} matching, B still gets msg once
  const msgSentP = waitFor(A, 'msg-sent', 3000, (m) => m && m.id === 'cafe1234abcd');
  let bSawAckMsg = false;
  const bAckMsgHandler = (m) => { if (m && m.id === 'cafe1234abcd') bSawAckMsg = true; };
  B.on('msg', bAckMsgHandler);
  A.emit('msg', { roomId, text: 'delivery ack', id: 'cafe1234abcd' });
  const msgSent = await msgSentP;
  await sleep(300);
  B.off('msg', bAckMsgHandler);
  assertCond('2g. A receives msg-sent {id} matching its message id', msgSent && msgSent.id === 'cafe1234abcd', JSON.stringify(msgSent));
  assertCond('2g-e. B still receives the msg exactly once', bSawAckMsg, 'seen=' + bSawAckMsg);

  // (2h) read receipt: B emits msg-seen -> A receives msg-seen {id}
  const seenId = 'beefcafe5678';
  const seenAckP = waitFor(A, 'msg-seen', 3000, (m) => m && m.id === seenId);
  const seenTargetP = waitFor(B, 'msg', 3000, (m) => m && m.id === seenId);
  A.emit('msg', { roomId, text: 'seen test', id: seenId });
  const seenTarget = await seenTargetP;
  assertCond('2h-0. seen-test msg relayed with id', seenTarget && seenTarget.id === seenId, JSON.stringify(seenTarget));
  B.emit('msg-seen', { roomId, id: seenId });
  const seenAck = await seenAckP;
  assertCond('2h. B msg-seen -> A receives msg-seen {id}', seenAck && seenAck.id === seenId, JSON.stringify(seenAck));

  // (3c) reactions: react, live counts, own flag, remove, invalid input
  const reactTargetP = waitFor(A, 'msg', 3000, (m) => m && m.text === 'react to me');
  B.emit('msg', { roomId, text: 'react to me' });
  const reactTarget = await reactTargetP;
  const reactionMsgId = reactTarget && reactTarget.id;
  assertCond('3c-0. B msg reaches A with id', typeof reactionMsgId === 'string' && reactionMsgId.length > 0, JSON.stringify(reactTarget));

  const react1P = waitFor(B, 'reaction', 3000, (r) => r && r.msgId === reactionMsgId && r.mine === null);
  A.emit('react', { roomId, msgId: reactionMsgId, emoji: '👍' });
  const react1 = await react1P;
  assertCond(
    '3c. A reacts 👍 -> B sees {"👍":1}, mine null',
    react1 && react1.roomId === roomId && react1.msgId === reactionMsgId && react1.reactions && react1.reactions['👍'] === 1 && Object.keys(react1.reactions).length === 1 && react1.mine === null,
    JSON.stringify(react1)
  );

  const react2P = waitFor(A, 'reaction', 3000, (r) => r && r.msgId === reactionMsgId && r.reactions && r.reactions['👍'] === 2);
  B.emit('react', { roomId, msgId: reactionMsgId, emoji: '👍' });
  const react2 = await react2P;
  assertCond(
    '3d. B also reacts -> A sees {"👍":2}, mine 👍',
    react2 && react2.reactions && react2.reactions['👍'] === 2 && Object.keys(react2.reactions).length === 1 && react2.mine === '👍',
    JSON.stringify(react2)
  );

  const react3P = waitFor(B, 'reaction', 3000, (r) => r && r.msgId === reactionMsgId && r.reactions && r.reactions['👍'] === 1 && r.mine === '👍');
  A.emit('react', { roomId, msgId: reactionMsgId, emoji: null });
  const react3 = await react3P;
  assertCond(
    '3e. A removes reaction -> B sees reduced count {"👍":1}, mine 👍',
    react3 && react3.reactions && react3.reactions['👍'] === 1 && Object.keys(react3.reactions).length === 1 && react3.mine === '👍',
    JSON.stringify(react3)
  );

  let invalidSeen = false;
  const invalidHandler = () => { invalidSeen = true; };
  B.on('reaction', invalidHandler);
  A.emit('react', { roomId, msgId: reactionMsgId, emoji: '🤡' });
  await sleep(400);
  B.off('reaction', invalidHandler);
  assertCond('3f. invalid emoji -> no reaction event within 400ms', !invalidSeen, 'seen=' + invalidSeen);

  // (2d) replyTo relay: valid kept intact, invalid stripped, long text clamped
  const replyBaseP = waitFor(A, 'msg', 3000, (m) => m && m.text === 'reply base');
  B.emit('msg', { roomId, text: 'reply base' });
  const replyBase = await replyBaseP;
  const replyTargetId = replyBase && replyBase.id;
  assertCond('2d-0. reply base msg carries id (relayed to partner A)', typeof replyTargetId === 'string' && replyTargetId.length > 0, JSON.stringify(replyBase));

  const replyOkP = waitFor(B, 'msg', 3000, (m) => m && m.text === 'replying to you');
  A.emit('msg', { roomId, text: 'replying to you', replyTo: { id: replyTargetId, text: 'hello quote' } });
  const replyOk = await replyOkP;
  assertCond(
    '2d. valid replyTo relayed intact {id, text}',
    replyOk && replyOk.replyTo && replyOk.replyTo.id === replyTargetId && replyOk.replyTo.text === 'hello quote',
    JSON.stringify(replyOk)
  );

  const replyBadP = waitFor(B, 'msg', 3000, (m) => m && m.text === 'bad reply');
  A.emit('msg', { roomId, text: 'bad reply', replyTo: { id: 123, text: 'x' } });
  const replyBad = await replyBadP;
  assertCond(
    '2e. invalid replyTo stripped from relayed payload',
    replyBad && replyBad.replyTo === undefined,
    JSON.stringify(replyBad)
  );

  const replyLongP = waitFor(B, 'msg', 3000, (m) => m && m.text === 'long reply');
  A.emit('msg', { roomId, text: 'long reply', replyTo: { id: replyTargetId, text: 'a'.repeat(300) } });
  const replyLong = await replyLongP;
  assertCond(
    '2f. replyTo text clamped to 200 chars',
    replyLong && replyLong.replyTo && typeof replyLong.replyTo.text === 'string' && replyLong.replyTo.text.length === 200,
    'len=' + (replyLong && replyLong.replyTo ? replyLong.replyTo.text.length : 'none')
  );

  // (4) report: A reports B -> B flat-banned 5 sec, pair closed
  const orderSeen = [];
  const ordBanned = () => orderSeen.push('banned');
  const ordLeft = () => orderSeen.push('partner-left');
  B.on('banned', ordBanned);
  B.on('partner-left', ordLeft);

  const bannedBP = waitFor(B, 'banned');
  const leftBP = waitFor(B, 'partner-left');
  const reportAckP = new Promise((resolve) => A.emit('report', { roomId, reason: 'test report' }, resolve));
  const [bannedB, leftB, reportAck] = await Promise.all([bannedBP, leftBP, reportAckP]);
  B.off('banned', ordBanned);
  B.off('partner-left', ordLeft);

  assertCond(
    '4a. B banned via report: until ~= now+5s (+-2s), seconds=5, notice',
    bannedB &&
      typeof bannedB.until === 'number' &&
      Math.abs(bannedB.until - (Date.now() + 5 * 1000)) < 2000 &&
      bannedB.seconds === 5 &&
      bannedB.notice === 'Someone reported you — you are blocked for 5 seconds',
    JSON.stringify(bannedB)
  );
  assertCond(
    '4b. B partner-left AFTER banned',
    leftB && leftB.roomId === roomId && orderSeen.join(',') === 'banned,partner-left',
    JSON.stringify(leftB) + ' order=' + orderSeen.join(',')
  );
  assertCond(
    '4c. A report ack ok + notice',
    reportAck && reportAck.ok === true && reportAck.notice === 'Report submitted — saved for review',
    JSON.stringify(reportAck)
  );

  // (5) B tries find -> banned again
  const findBannedP = waitFor(B, 'banned');
  B.emit('find', { self: 'female', want: 'male' });
  const findBanned = await findBannedP;
  assertCond('5. B find after report -> banned again', findBanned && typeof findBanned.until === 'number' && findBanned.until > Date.now() && findBanned.notice === 'You are temporarily blocked due to abusive language or a report', JSON.stringify(findBanned));

  // (6) report row in db with against suffix
  await sleep(200);
  const queryScript =
    "const { db } = require('./src/db');\n" +
    "const row = db.prepare('SELECT session_key, reason FROM reports WHERE session_key = ?').get('sessA1234') || null;\n" +
    "console.log(JSON.stringify(row));\n" +
    "process.exit(0);";
  const rowJson = await new Promise((resolve, reject) => {
    const q = spawn(process.execPath, ['-e', queryScript], { cwd: path.join(__dirname, '..') });
    let out = '';
    q.stdout.on('data', (d) => { out += d; });
    q.stderr.on('data', (d) => { out += d; });
    q.on('exit', (code) => (code === 0 ? resolve(out.trim()) : reject(new Error('report-row query failed: ' + out))));
  });
  const row = JSON.parse(rowJson);
  assertCond(
    '6. report row persisted with against suffix',
    !!row && row.session_key === 'sessA1234' && row.reason === 'test report | against: sessB5678',
    JSON.stringify(row)
  );

  // (7) A can pair with C normally after report
  const C = await connectClient('sessC9012', '10.0.0.3');
  C.sessionKeyLabel = 'C';
  const pairAP = waitFor(A, 'paired');
  const pairCP = waitFor(C, 'paired');
  A.emit('find', { self: 'male', want: 'female' });
  C.emit('find', { self: 'female', want: 'male' });
  const [pA2, pC2] = await Promise.all([pairAP, pairCP]);
  assertCond('7. A+C paired same roomId after report', pA2 && pC2 && pA2.roomId === pC2.roomId, 'A=' + JSON.stringify(pA2) + ' C=' + JSON.stringify(pC2));
  const roomId2 = pA2.roomId;

  // (8) voice relay + rtc-signal
  for (let i = 0; i < 5; i++) {
    const warmC = waitFor(C, 'msg');
    A.emit('msg', { roomId: roomId2, text: 'warm a' + i });
    await warmC;
    const warmA = waitFor(A, 'msg');
    C.emit('msg', { roomId: roomId2, text: 'warm c' + i });
    await warmA;
  }
  const vreqP = waitFor(A, 'voice-request');
  C.emit('voice-request', { roomId: roomId2 });
  const vreq = await vreqP;
  assertCond('8a. voice-request relayed C->A', vreq && vreq.roomId === roomId2, JSON.stringify(vreq));

  const vaccP = waitFor(C, 'voice-accepted');
  A.emit('voice-accept', { roomId: roomId2 });
  const vacc = await vaccP;
  assertCond('8b. voice-accept relayed A->C as voice-accepted', vacc && vacc.roomId === roomId2, JSON.stringify(vacc));

  const signalP = waitFor(C, 'rtc-signal');
  const signalData = { type: 'offer', sdp: 'x' };
  A.emit('rtc-signal', { roomId: roomId2, data: signalData });
  const sig = await signalP;
  assertCond('8c. rtc-signal relayed A->C with same data', sig && sig.roomId === roomId2 && JSON.stringify(sig.data) === JSON.stringify(signalData), JSON.stringify(sig));

  // (9) skip
  const left2P = waitFor(C, 'partner-left');
  A.emit('skip', { roomId: roomId2 });
  const left2 = await left2P;
  assertCond('9. A skip -> C partner-left (reason left)', left2 && left2.roomId === roomId2 && left2.reason === 'left', JSON.stringify(left2));

  const pairAP3 = waitFor(A, 'paired');
  const pairCP3 = waitFor(C, 'paired');
  A.emit('find', { self: 'male', want: 'female' });
  C.emit('find', { self: 'female', want: 'male' });
  const [pA4, pC4] = await Promise.all([pairAP3, pairCP3]);
  assertCond('8d-0. A+C paired fresh for voice gate', pA4 && pC4 && pA4.roomId === pC4.roomId, 'A=' + JSON.stringify(pA4) + ' C=' + JSON.stringify(pC4));
  const roomId4 = pA4.roomId;

  let cRingSeen = false;
  const cRingHandler = () => { cRingSeen = true; };
  C.on('voice-request', cRingHandler);
  const vrestP = waitFor(A, 'voice-restricted', 3000);
  A.emit('voice-request', { roomId: roomId4 });
  const vrest = await vrestP;
  await sleep(400);
  C.off('voice-request', cRingHandler);
  assertCond(
    "8d. under 10 msgs voice-request -> A gets voice-restricted with exact string",
    vrest && vrest.message === "You can't call the BeautifulSoul untill 10 message",
    JSON.stringify(vrest)
  );
  assertCond('8d-e. C receives NO voice-request within 400ms', !cRingSeen, 'seen=' + cRingSeen);

  for (let i = 0; i < 5; i++) {
    const gateC = waitFor(C, 'msg');
    A.emit('msg', { roomId: roomId4, text: 'gate a' + i });
    await gateC;
    const gateA = waitFor(A, 'msg');
    C.emit('msg', { roomId: roomId4, text: 'gate c' + i });
    await gateA;
  }
  const vreq2P = waitFor(C, 'voice-request');
  A.emit('voice-request', { roomId: roomId4 });
  const vreq2 = await vreq2P;
  assertCond('8e. after 10 msgs voice-request IS relayed to C', vreq2 && vreq2.roomId === roomId4, JSON.stringify(vreq2));

  const left4P = waitFor(C, 'partner-left');
  A.emit('skip', { roomId: roomId4 });
  const left4 = await left4P;
  assertCond('8f. A skip closes gated pair', left4 && left4.roomId === roomId4, JSON.stringify(left4));

  // (10) abuse: 1st offense = sender-only warn + relay block (room stays open),
  // 2nd offense = real 1-hour ban + partner-left
  const pairAP2 = waitFor(A, 'paired');
  const pairCP2 = waitFor(C, 'paired');
  A.emit('find', { self: 'male', want: 'female' });
  C.emit('find', { self: 'female', want: 'male' });
  const [pA3, pC3] = await Promise.all([pairAP2, pairCP2]);
  assertCond('10a. A+C paired again', pA3 && pC3 && pA3.roomId === pC3.roomId, 'A=' + JSON.stringify(pA3) + ' C=' + JSON.stringify(pC3));
  const roomId3 = pA3.roomId;

  let cSawAbuse = false;
  const cAbuseHandler = () => { cSawAbuse = true; };
  C.on('msg', cAbuseHandler);
  let cLeftEarly = false;
  const cLeftEarlyHandler = () => { cLeftEarly = true; };
  C.on('partner-left', cLeftEarlyHandler);
  const warnP = waitFor(A, 'msg-blocked');
  A.emit('msg', { roomId: roomId3, text: 'tui ekta ' + abuseWord });
  const warn = await warnP;
  await sleep(400);
  C.off('msg', cAbuseHandler);
  C.off('partner-left', cLeftEarlyHandler);
  assertCond(
    '10b. 1st abusive msg -> A gets msg-blocked community-guidelines notice',
    warn && warn.notice === 'Your message was blocked for violating the community guidelines. Sending another abusive message will ban you from messaging for 1 hour.',
    JSON.stringify(warn)
  );
  assertCond('10c. 1st abusive msg NOT relayed to C within 400ms', !cSawAbuse, 'seen=' + cSawAbuse);
  assertCond('10d. 1st offense does NOT fire partner-left within 400ms', !cLeftEarly, 'seen=' + cLeftEarly);

  const stillP = waitFor(C, 'msg');
  A.emit('msg', { roomId: roomId3, text: 'still here' });
  const still = await stillP;
  assertCond('10e. pair stays open after warning: normal msg still relays', still && still.text === 'still here' && still.roomId === roomId3, JSON.stringify(still));

  const bannedP = waitFor(A, 'banned');
  const left3P = waitFor(C, 'partner-left');
  A.emit('msg', { roomId: roomId3, text: abuseWord + ' again ' + abuseWord });
  const banned = await bannedP;
  const left3 = await left3P;
  assertCond(
    '10f. 2nd abusive msg -> A banned ~1h',
    banned && typeof banned.until === 'number' && Math.abs(banned.until - (Date.now() + 60 * 60 * 1000)) < 5000 && banned.notice === 'You are banned from messaging for 1 hour due to repeated abusive language.',
    JSON.stringify(banned)
  );
  assertCond('10g. C gets partner-left on the 1h ban', left3 && left3.roomId === roomId3, JSON.stringify(left3));

  const bannedSendP = waitFor(A, 'banned');
  A.emit('msg', { roomId: roomId3, text: 'hello?' });
  const bannedSend = await bannedSendP;
  assertCond(
    '10h. further send while banned -> banned again with remaining-time notice',
    bannedSend && bannedSend.until === banned.until && bannedSend.notice === 'You are banned from messaging. Remaining time is shown below.',
    JSON.stringify(bannedSend)
  );

  // (11) A reconnects -> find -> banned again
  A.disconnect();
  await sleep(200);
  const A2 = await connectClient('sessA1234', '10.0.0.1');
  A2.sessionKeyLabel = 'A2';
  const bannedAgainP = waitFor(A2, 'banned');
  A2.emit('find', { self: 'male', want: 'female' });
  const bannedAgain = await bannedAgainP;
  assertCond('11. A reconnect + find -> banned again', bannedAgain && typeof bannedAgain.until === 'number' && bannedAgain.until > Date.now() && bannedAgain.notice === 'You are temporarily blocked due to abusive language or a report', JSON.stringify(bannedAgain));

  // (11b) marketing + contact: sender-only msg-blocked notices, never relayed, never banned
  const D = await connectClient('sessD4444', '10.0.0.4');
  D.sessionKeyLabel = 'D';
  const pairDP = waitFor(D, 'paired');
  const pairCP4 = waitFor(C, 'paired');
  D.emit('find', { self: 'male', want: 'female' });
  C.emit('find', { self: 'female', want: 'male' });
  const [pD, pC5] = await Promise.all([pairDP, pairCP4]);
  assertCond('11b-0. C+D paired for marketing/contact tests', pD && pC5 && pD.roomId === pC5.roomId, 'D=' + JSON.stringify(pD) + ' C=' + JSON.stringify(pC5));
  const roomId5 = pD.roomId;

  let cSawMkt = false;
  const cMktHandler = () => { cSawMkt = true; };
  C.on('msg', cMktHandler);
  const mktBlockedP = waitFor(D, 'msg-blocked');
  D.emit('msg', { roomId: roomId5, text: 'Buy now, best price!' });
  const mktBlocked = await mktBlockedP;
  await sleep(400);
  C.off('msg', cMktHandler);
  assertCond(
    '11b-1. marketing msg -> D gets msg-blocked marketing notice',
    mktBlocked && mktBlocked.notice === 'Your message was blocked: promotional or marketing content is not allowed here.',
    JSON.stringify(mktBlocked)
  );
  assertCond('11b-2. marketing msg NOT relayed to C within 400ms', !cSawMkt, 'seen=' + cSawMkt);

  const contactBlockedP = waitFor(D, 'msg-blocked');
  D.emit('msg', { roomId: roomId5, text: 'add me https://bit.ly/deal or whatsapp me' });
  const contactBlocked = await contactBlockedP;
  assertCond(
    '11b-3. contact/link msg -> D gets msg-blocked contact notice',
    contactBlocked && contactBlocked.notice === 'Your message was blocked: sharing links, phone numbers, or contact details is not allowed here.',
    JSON.stringify(contactBlocked)
  );

  const normalP = waitFor(C, 'msg');
  D.emit('msg', { roomId: roomId5, text: 'ok normal message' });
  const normal = await normalP;
  assertCond('11b-4. after blocks normal msg still relays (blocks never ban)', normal && normal.text === 'ok normal message', JSON.stringify(normal));

  const left5P = waitFor(C, 'partner-left');
  D.emit('skip', { roomId: roomId5 });
  const left5 = await left5P;
  assertCond('11b-5. D skip closes test pair', left5 && left5.roomId === roomId5, JSON.stringify(left5));
  D.disconnect();
  await sleep(100);

  // (12) /api/online counts sane
  const onlineRes = await fetch('http://localhost:3999/api/online');
  const onlineBody = await onlineRes.json();
  assertCond(
    '12. GET /api/online sane',
    onlineRes.ok && Number.isInteger(onlineBody.online) && onlineBody.online >= 3 && onlineBody.activePairs === 0,
    JSON.stringify(onlineBody)
  );

  // (13) gender matching: mismatched wants never pair; valid cross pair does
  const M1 = await connectClient('sessM1111', '10.0.1.1');
  M1.sessionKeyLabel = 'M1';
  const F1 = await connectClient('sessF2222', '10.0.1.2');
  F1.sessionKeyLabel = 'F1';
  const F2 = await connectClient('sessF3333', '10.0.1.3');
  F2.sessionKeyLabel = 'F2';

  const searchM1 = waitFor(M1, 'searching');
  M1.emit('find', { self: 'male', want: 'female' });
  const sM1 = await searchM1;
  assertCond('13a. M1 (male, wants female) -> searching', sM1 && typeof sM1.position === 'number', JSON.stringify(sM1));

  let pairedM1 = false;
  let pairedF1 = false;
  M1.on('paired', () => { pairedM1 = true; });
  F1.on('paired', () => { pairedF1 = true; });
  const searchF1 = waitFor(F1, 'searching');
  F1.emit('find', { self: 'female', want: 'female' });
  const sF1 = await searchF1;
  assertCond('13b. F1 (female, wants female) -> searching, not paired with M1', sF1 && typeof sF1.position === 'number', JSON.stringify(sF1));
  await sleep(700);
  assertCond('13c. mismatched preferences stay searching (no paired within 700ms)', !pairedM1 && !pairedF1, 'M1paired=' + pairedM1 + ' F1paired=' + pairedF1);

  const pairM1 = waitFor(M1, 'paired');
  const pairF2 = waitFor(F2, 'paired');
  F2.emit('find', { self: 'female', want: 'male' });
  const [pM1, pF2] = await Promise.all([pairM1, pairF2]);
  assertCond('13d. cross pair works: M1 (male, wants female) + F2 (female, wants male)', pM1 && pF2 && pM1.roomId === pF2.roomId, 'M1=' + JSON.stringify(pM1) + ' F2=' + JSON.stringify(pF2));

  const leftF2P = waitFor(F2, 'partner-left');
  M1.emit('skip', { roomId: pM1.roomId });
  const leftF2 = await leftF2P;
  assertCond('13d-e. skip reason is left', leftF2 && leftF2.reason === 'left', JSON.stringify(leftF2));

  // (13e) abrupt disconnect -> partner-left with reason 'connection'
  const pairM2 = waitFor(M1, 'paired');
  const pairF3 = waitFor(F2, 'paired');
  M1.emit('find', { self: 'male', want: 'female' });
  F2.emit('find', { self: 'female', want: 'male' });
  const [pM2, pF3] = await Promise.all([pairM2, pairF3]);
  assertCond('13e-0. M1+F2 paired for disconnect test', pM2 && pF3 && pM2.roomId === pF3.roomId, '');
  const connLeftP = waitFor(M1, 'partner-left');
  F2.disconnect();
  const connLeft = await connLeftP;
  assertCond(
    '13e. abrupt disconnect -> partner-left reason connection',
    connLeft && connLeft.roomId === pM2.roomId && connLeft.reason === 'connection',
    JSON.stringify(connLeft)
  );
  [A2, B, C, M1, F1, F2].forEach((s) => s.disconnect());
  await sleep(100);

  // (14) public stats + feedback endpoints
  const statsRes = await fetch('http://localhost:3999/api/stats');
  const statsBody = await statsRes.json().catch(() => null);
  assertCond(
    '14a. GET /api/stats: ok + all six keys present as finite numbers',
    !!statsRes && statsRes.ok && !!statsBody &&
      Number.isInteger(statsBody.sessions) &&
      Number.isInteger(statsBody.pairs) &&
      Number.isInteger(statsBody.messages) &&
      Number.isInteger(statsBody.calls) &&
      typeof statsBody.voiceMinutes === 'number' && Number.isFinite(statsBody.voiceMinutes) &&
      Number.isInteger(statsBody.reports),
    'status=' + (statsRes && statsRes.status) + ' body=' + JSON.stringify(statsBody)
  );

  const fbRes = await fetch('http://localhost:3999/api/feedback', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ name: 'Test', email: 't@example.com', message: 'This app is really nice to use!' }),
  });
  const fbBody = await fbRes.json().catch(() => null);
  assertCond(
    '14b. POST /api/feedback valid -> 201 {"ok":true}',
    fbRes.status === 201 && !!fbBody && fbBody.ok === true,
    'status=' + fbRes.status + ' body=' + JSON.stringify(fbBody)
  );

  await sleep(200);
  const fbPersistScript =
    "const { get } = require('./src/db');\n" +
    "const row = get('SELECT name, email, message FROM feedback WHERE name = ? AND email = ?', ['Test', 't@example.com']) || null;\n" +
    "console.log(JSON.stringify(row));\n" +
    "process.exit(0);";
  const fbJson = await new Promise((resolve, reject) => {
    const q = spawn(process.execPath, ['-e', fbPersistScript], { cwd: path.join(__dirname, '..') });
    let out = '';
    q.stdout.on('data', (d) => { out += d; });
    q.stderr.on('data', (d) => { out += d; });
    q.on('exit', (code) => (code === 0 ? resolve(out.trim()) : reject(new Error('feedback-row query failed: ' + out))));
  });
  const fbRow = JSON.parse(fbJson);
  assertCond(
    '14c. feedback row persisted in DB',
    !!fbRow && fbRow.name === 'Test' && fbRow.email === 't@example.com' && /nice to use/.test(fbRow.message),
    JSON.stringify(fbRow)
  );

  const fbShortRes = await fetch('http://localhost:3999/api/feedback', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ name: 'T', message: 'short' }),
  });
  const fbShortBody = await fbShortRes.json().catch(() => null);
  assertCond(
    '14d. POST /api/feedback short message -> 400 with fields.message',
    fbShortRes.status === 400 && !!fbShortBody && fbShortBody.error === 'validation failed' && !!fbShortBody.fields && typeof fbShortBody.fields.message === 'string',
    'status=' + fbShortRes.status + ' body=' + JSON.stringify(fbShortBody)
  );

  const fbEmailRes = await fetch('http://localhost:3999/api/feedback', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ email: 'not-an-email', message: 'This message is long enough for validation.' }),
  });
  const fbEmailBody = await fbEmailRes.json().catch(() => null);
  assertCond(
    '14e. POST /api/feedback invalid email -> 400 with fields.email',
    fbEmailRes.status === 400 && !!fbEmailBody && fbEmailBody.error === 'validation failed' && !!fbEmailBody.fields && typeof fbEmailBody.fields.email === 'string',
    'status=' + fbEmailRes.status + ' body=' + JSON.stringify(fbEmailBody)
  );

  const serverExited = new Promise((resolve) => server.once('exit', (code) => resolve(code)));
  server.kill();
  const exitCode = await serverExited;
  await sleep(100);

  rmDbFiles();
  const dbGone =
    !fs.existsSync(path.join(__dirname, '..', 'data', 'bs.db')) &&
    !fs.existsSync(path.join(__dirname, '..', 'data', 'bs.db-wal')) &&
    !fs.existsSync(path.join(__dirname, '..', 'data', 'bs.db-shm'));
  assertCond('cleanup: server stopped, data/bs.db (+wal/shm) deleted', dbGone, 'server exit=' + exitCode);

  console.log('\n' + passCount + ' passed, ' + failCount + ' failed');
  if (failCount > 0) {
    console.log('Failed checks:');
    for (const f of failed) console.log(' - ' + f);
    process.exit(1);
  }
  process.exit(0);
}

main().catch((err) => {
  console.log('FAIL  fatal: ' + (err && err.stack ? err.stack : err));
  process.exit(1);
});