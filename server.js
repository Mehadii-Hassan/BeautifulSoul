'use strict';

const express = require('express');
const compression = require('compression');
const path = require('node:path');
const http = require('node:http');
const fs = require('node:fs');
const crypto = require('node:crypto');
const { Server } = require('socket.io');
const { createPairNamespace } = require('./src/pair');
const { all, getStat } = require('./src/db');

const app = express();

app.use(compression());
app.use(express.json());

const PUBLIC_DIR = path.join(__dirname, 'public');
const VERSIONED_ASSETS = ['css/style.css', 'js/app.js', 'js/admin.js'];

function assetVersion(relPath) {
  try {
    return String(Math.floor(fs.statSync(path.join(PUBLIC_DIR, relPath)).mtimeMs));
  } catch (e) {
    return null;
  }
}

function injectAssetVersions(html) {
  try {
    for (const asset of VERSIONED_ASSETS) {
      const v = assetVersion(asset);
      if (!v) continue;
      const escaped = asset.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      const pattern = new RegExp('(href|src)=([\'"])' + escaped + '\\2', 'g');
      html = html.replace(pattern, (m, attr, q) => attr + '=' + q + asset + '?v=' + v + q);
    }
    return html;
  } catch (e) {
    return html;
  }
}

function sendVersionedHtml(res, file) {
  res.set('Cache-Control', 'no-store');
  const full = path.join(PUBLIC_DIR, file);
  let html;
  try {
    html = fs.readFileSync(full, 'utf8');
  } catch (e) {
    res.sendFile(full);
    return;
  }
  res.type('html').send(injectAssetVersions(html));
}

app.get('/', (req, res) => {
  sendVersionedHtml(res, 'index.html');
});

app.use('/img', express.static(path.join(PUBLIC_DIR, 'img'), { maxAge: '1h' }));

app.use(
  express.static(PUBLIC_DIR, {
    maxAge: '7d',
    setHeaders(res, filePath) {
      if (filePath.endsWith('.html')) {
        res.setHeader('Cache-Control', 'no-store');
      }
    },
  })
);

app.get('/api/health', (req, res) => {
  res.json({ ok: true, name: 'Beautiful Soul' });
});

const server = http.createServer(app);
const io = new Server(server, { cors: { origin: true, credentials: true } });

const pairState = createPairNamespace(io);

io.use((socket, next) => {
  const auth = socket.handshake.auth || {};
  const raw = auth.sessionKey;
  socket.data.sessionKey =
    typeof raw === 'string' && raw.length >= 8 && raw.length <= 64
      ? raw
      : crypto.randomBytes(16).toString('hex');

  const fwd = socket.handshake.headers['x-forwarded-for'];
  const forwarded = Array.isArray(fwd) ? fwd[0] : fwd;
  const ip = (typeof forwarded === 'string' && forwarded.trim() ? forwarded.split(',')[0].trim() : '') ||
    socket.handshake.address || '';
  socket.data.ip = ip;
  next();
});

app.get('/api/online', (req, res) => {
  res.json({ online: io.engine.clientsCount, activePairs: pairState.getActivePairs() });
});

app.get('/admin', (req, res) => {
  sendVersionedHtml(res, 'admin.html');
});

function sha256Str(s) {
  return crypto.createHash('sha256').update(String(s), 'utf8').digest();
}

function maskKey(key) {
  const s = String(key == null ? '' : key);
  return s ? s.slice(0, 8) + '…' : s;
}

app.get('/api/admin/stats', (req, res) => {
  const adminKey = process.env.ADMIN_KEY;
  if (!adminKey) return res.status(503).json({ error: 'ADMIN_KEY not configured' });

  const provided = typeof req.get('x-admin-key') === 'string' ? req.get('x-admin-key') : '';
  let authed = false;
  try {
    authed = crypto.timingSafeEqual(sha256Str(provided), sha256Str(adminKey));
  } catch (e) {
    authed = false;
  }
  if (!authed) return res.status(403).json({ error: 'forbidden' });

  const now = Date.now();
  let activeBans = 0;
  let topSessions = [];
  let recentReports = [];
  let activeBanRows = [];
  try {
    const banCountRows = all('SELECT COUNT(*) AS n FROM bans WHERE until > ?', [now]);
    activeBans = banCountRows && banCountRows[0] ? Number(banCountRows[0].n) || 0 : 0;
    topSessions = all(
      'SELECT session_key, msg_count, call_seconds, first_seen, last_seen FROM sessions ORDER BY msg_count DESC, last_seen DESC LIMIT 10'
    );
    recentReports = all('SELECT id, reason, created_at FROM reports ORDER BY id DESC LIMIT 20');
    activeBanRows = all('SELECT key, until, count FROM bans WHERE until > ? ORDER BY until DESC', [now]);
  } catch (e) {}

  res.json({
    online: io.engine.clientsCount,
    activePairs: pairState.getActivePairs(),
    stats: {
      total_sessions: getStat('total_sessions'),
      total_pairs: getStat('total_pairs'),
      total_messages: getStat('total_messages'),
      total_calls: getStat('total_calls'),
      total_voice_seconds: getStat('total_voice_seconds'),
      total_reports: getStat('total_reports'),
    },
    activeBans,
    sessions: topSessions.map((s) => ({
      session_key: maskKey(s.session_key),
      msg_count: Number(s.msg_count) || 0,
      call_seconds: Number(s.call_seconds) || 0,
      first_seen: Number(s.first_seen) || 0,
      last_seen: Number(s.last_seen) || 0,
    })),
    reports: recentReports.map((r) => ({
      id: r.id,
      reason: r.reason,
      created_at: Number(r.created_at) || 0,
    })),
    bans: activeBanRows.map((b) => ({
      key: maskKey(b.key),
      until: Number(b.until) || 0,
      count: Number(b.count) || 0,
    })),
  });
});

const PORT = process.env.PORT || 3000;
server.listen(PORT, () => {
  console.log('Beautiful Soul server listening on http://localhost:' + PORT);
});

