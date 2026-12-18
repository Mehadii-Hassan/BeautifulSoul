'use strict';

const express = require('express');
const compression = require('compression');
const path = require('node:path');
const http = require('node:http');
const crypto = require('node:crypto');
const { Server } = require('socket.io');
const { createPairNamespace } = require('./src/pair');

const app = express();

app.use(compression());
app.use(express.json());
app.get('/', (req, res) => {
  res.set('Cache-Control', 'no-store');
  res.sendFile(path.join(__dirname, 'public', 'index.html'));
});

app.use(
  express.static(path.join(__dirname, 'public'), {
    maxAge: '1h',
    setHeaders(res, filePath) {
      if (path.basename(filePath) === 'index.html') {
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

const PORT = process.env.PORT || 3000;
server.listen(PORT, () => {
  console.log('Beautiful Soul server listening on http://localhost:' + PORT);
});

