# 💚 Beautiful Soul — Voice & text chat with a random stranger, no login

**Beautiful Soul** is an anonymous chat + voice platform. The idea in one line: **no login, no registration — open the site, hit "Male Soul" or "Female Soul" (who you want to talk to), and you are instantly paired with someone new.**

> An anonymous, login-free platform where two random people get paired instantly — text chat plus real-time voice calls over WebRTC (peer-to-peer). No names, no accounts, no phone numbers. When you are done, hit **⏭ Next Beautiful Soul** and meet someone else.

---

## ✨ Concept

- **No login/registration** — you are simply there when the page opens. On first visit the browser generates a random anonymous session key (32-hex) stored in `localStorage`; that is your only "identity".
- **Instant pairing, your type only** — hitting **Male Soul** or **Female Soul** puts you in the server's waiting queue with the gender you picked; you are only paired with someone whose gender matches what you asked for (and whose ask matches your gender). Non-matching waiting users simply stay in the queue until a compatible person joins.
- **Gender matching** — the two hero buttons pick the gender of the partner you **want**. The first time, a small "Before we start" modal asks your own gender (**I am Male / I am Female**); it is stored once in `localStorage` (`bs_gender`) and a muted "You are: Male — change" control on the hero lets you change it anytime. The searching label reflects your pick ("Looking for a Male Soul…"). Matching is strict both ways: A (male, wants female) only pairs with B (female, wants male).

- **Text chat + voice calls** — text is real-time over socket.io; voice calls are **WebRTC P2P** (mic audio flows directly between the two browsers, not through the server) — the server only relays the signaling messages (offer/answer/candidates) needed to set up the connection.
- **⏭ Next Beautiful Soul button** — leaves the current partner and instantly starts searching for someone new; on the other side, the partner sees "Beautiful Soul left" and returns to idle.
- **Anonymous session** — when the pair breaks or a tab closes, nothing is kept; coming back in the same browser resumes the same session key (it exists only so ban counting works).

## 🚀 How to Run

```bash
# Requires Node.js 22+ (package.json sets "engines": { "node": ">=22" })
npm install   # once, on a new machine
npm start     # → http://localhost:3000
```

- If the `PORT` env var is set it is used; otherwise 3000.
- The database `data/bs.db` (SQLite, `node:sqlite`) is auto-created on first run — only ban keys, reports and feedback messages are saved there (see Moderation below).

---

## 🧪 Test Guide — 2 people / 2 phones

### (a) Two windows on the same PC

1. **Window 1:** `http://localhost:3000` → hit **Male Soul** or **Female Soul** → the first time a small modal asks "I am Male / I am Female" (pick what *you* are) → you should see "Looking for a Male Soul…"/"Looking for a Female Soul…".
2. **Window 2:** do the same with the **opposite** button (one picks Male Soul, the other Female Soul, and each picked what the other *is*) → both windows pair instantly (the online count in the header shows 2). Two users who both want the same gender stay searching — strict matching.
3. **Text chat** should work properly — test messages and the typing indicator on both sides.
4. **Voice:** click the 🎙️ voice button in one window → an incoming call modal appears in the other → **Accept** and they connect.
5. ⚠️ **Warning:** two windows on the same PC share the same mic, so voice will **echo/feedback** — this is not a bug. Use headphones to check whether voice works, or use method (b) below with two devices.

### (b) PC + phone / 2 phones — same Wi-Fi

1. On the PC run `ipconfig` → find **Wireless LAN adapter Wi-Fi → IPv4 Address** (e.g. `192.168.0.105`).
2. Open in the phone's browser: `http://192.168.0.105:3000` (use the PC's IP) — the PC and the phone must be on the **same Wi-Fi**.
3. ✅ **TEXT chat works** fine.
4. ❌ **But for VOICE, mobile Chrome will not give the mic over http** — `getUserMedia` only runs in a **secure context** (HTTPS/localhost). Two solutions:

   - **(i) Chrome flag (on the phone):** open `chrome://flags/#unsafely-treat-insecure-origin-as-secure` in mobile Chrome → add the PC's origin (`http://192.168.0.105:3000`) to the box → **Enabled** → **Relaunch**. The mic will then work at that address.
   - **(ii) Easiest:** deploy for **free** on Render/Railway (see the Deploy section below) — you get auto-HTTPS, then test voice on the deployed URL from **two phones**. This is the recommended path.

### (c) Mic permission

On both devices the browser will show a **mic permission prompt** during a voice call — you must **Allow**; denying it means the call will not connect.

### (d) Avoiding echo

**Use headphones/earphones and there will be no echo** — on speakers the audio loops back into the mic. Headphones matter most for the same-PC test in (a).

### Moderation test

If you type an abusive word (any word from `data/abuse-words.txt`) in a message, the partner sees nothing; the sender immediately gets the ban overlay + countdown.

### Automated tests

```bash
node test/moderation.test.js   # 36 pass — abuse words, normalize, contact block, ban ladder
node test/pair.test.js         # 32 pass — boots the whole server+DB and runs the full pair/voice/report/gender-matching flow
```

---

## 🛡️ Moderation

- **Abuse word list:** `data/abuse-words.txt` — one word per line, `#` starts a comment. **Hot-reload:** saving the file makes the server re-read it immediately (`fs.watchFile`), no restart needed. The list includes English + Bangla words, a threat pattern (Bangla `khun korbo` / "kill you"), a leet-map (`1d10t` → `idiot`), Bangla digit normalization, and zero-width stripping — all built in.
- **Report → 5-minute ban:** when a partner reports you, the reported side is instantly **banned for 5 minutes** — the pair breaks and a new "Find a BeautifulSoul" is blocked. The report row is persisted in the DB.
- **Contact blocking:** phone numbers (`017…`, `+880…`), emails (including `gmail dot com`), URLs, and social media (facebook/whatsapp/telegram/`@username`) trigger a 10-minute block — the message never reaches the partner.
- **Escalating ban ladder:** when abusive language is detected the message is never delivered, the pair breaks immediately, and the sender gets a ban that escalates **per session: 10 → 20 → 40 → 80 → 160 minutes → 24 hours (1440)**. After that it stays at 24 hours. Bans apply to **both the session key and the IP** — a new tab in the same browser is blocked, and a new browser from the same IP is blocked too.
- **Privacy by design — messages are never stored:** no messages, no conversations, no identities are persisted anywhere. The DB keeps three things: **ban keys** (anonymous session-key/IP + punishment time, in the `bans` table), **reports** (anonymous session-key + reason, in the `reports` table) and **feedback messages** (what visitors submit through the feedback form, in the `feedback` table).

---

## 🌐 Public API

### `GET /api/stats` (public, no auth)

    {"sessions":0,"pairs":0,"messages":0,"calls":0,"voiceMinutes":0,"reports":0}

- All six values are numbers (`0` defaults), read from the internal stats table (`total_sessions`, `total_pairs`, `total_messages`, `total_calls`, `total_voice_seconds`, `total_reports`).
- `voiceMinutes` = `total_voice_seconds / 60`, rounded to one decimal.

### `POST /api/feedback` (public, no auth)

JSON body `{"name":"...","email":"...","message":"..."}` — the backend of the site's feedback form.

- `name` — optional; trimmed, max 60 characters.
- `email` — optional; if present it must look like `name@domain.tld` and be max 120 characters.
- `message` — required; trimmed length 10–1000 characters.
- Valid → `201 {"ok":true}` and the row is saved in the `feedback` table.
- Invalid → `400 {"error":"validation failed","fields":{...}}` with a short human-readable reason per bad field.
- Rate limited: max **5 accepted** messages per IP per 10 minutes → `429 {"error":"too many requests"}`.
- Responses are sent with `Cache-Control: no-store`.

---

## ☁️ Deploy (Render / Railway)

| Setting | Value |
|---|---|
| Build command | *(blank)* |
| Start command | `npm start` |
| `PORT` | Auto (the code reads `process.env.PORT`; falls back to 3000) |
| Node version | **>= 22** (`engines` is set — on Render use Environment → Node, on Railway set `NODE_VERSION=22`) |
| HTTPS | Auto — Render/Railway provide free TLS, no extra config needed |

- **⚠️ HTTPS is mandatory for voice:** `getUserMedia` only works in a secure context — a deployed site needs HTTPS for voice (default on Render/Railway). That is also why the easiest way to test voice on 2 phones (test guide (b) above) is a free deploy.
- **⚠️ TURN is built in:** voice is WebRTC P2P — for two browsers to find each other directly, `public/js/app.js` (`setupPC()`, `iceServers`) ships with public Google STUN **plus free OpenRelay TURN servers (UDP 80/443 and TCP 443/80)**. That covers most networks, including strict NATs and mobile carriers. If you ever need your own TURN, swap in your credentials there:

```js
pc = new RTCPeerConnection({
  iceServers: [
    { urls: ['stun:stun.l.google.com:19302', 'stun:stun1.l.google.com:19302'] },
    { urls: 'turn:standard.relay.metered.ca:80', username: 'YOUR_USER', credential: 'YOUR_PASS' },
    { urls: 'turn:standard.relay.metered.ca:443', username: 'YOUR_USER', credential: 'YOUR_PASS' },
    { urls: 'turns:standard.relay.metered.ca:443?transport=tcp', username: 'YOUR_USER', credential: 'YOUR_PASS' }
  ],
  iceCandidatePoolSize: 2
});
```

- The server itself is **stateless-ish** — only the live queue/pairs live in memory; even if `data/bs.db` is lost you only lose old bans/reports, and the app keeps running fine.

## 🛠️ Admin Dashboard (/admin)

- Open **`/admin`** on your deployed site (for example `https://beautiful-soul.onrender.com/admin`) and enter the **ADMIN_KEY** when asked.
- The key lives in **Render Dashboard → your service → Environment** — `render.yaml` auto-generates `ADMIN_KEY` on the first deploy, and Render shows its value there.
- It shows: live online count, active pairs, totals (sessions, pairs, messages, calls, voice minutes, reports), a **Feedback** card with the total feedback count, the last 20 reports, the last 20 feedback messages (Name / Email / Message / When), currently active bans with remaining time, and the top 10 sessions by message count. The page auto-refreshes every 5 seconds.
- Read-only and key-gated — the key is sent as an `x-admin-key` header and compared with a timing-safe hash on the server. Nothing identifying is exposed: session and ban keys are masked to their first 8 characters.

---

---

## 🔒 Privacy Stance

- **No accounts, no names, no numbers, no emails** — nothing is ever asked.
- Your only identity is an **anonymous session key** (random 32-hex) that stays in your browser (`localStorage`).
- Chat messages are **never stored on the server** — the server only relays each message and then forgets it. Voice audio **never touches the server** (P2P).
- Only three things are saved in the DB: ban keys (to keep blocks in place), reports (complaints) and feedback messages (the name/email/message someone chose to type into the feedback form). Ban keys and reports carry no name or contact info — just a random key.
- Still, be careful: sharing your phone number or address in chat is risky — staying anonymous is recommended. 18+ • Be respectful.

---

## 💰 Monetization Ideas (future)

- **Voice-minutes premium:** free tier gets limited voice minutes per day; premium gets unlimited + HD audio.
- **Landing ads:** ads only on the landing/idle screen — never inside chats or calls.
- **Verified tier:** optional (still anonymous) verified badge — a small challenge or app rating; supporter style.

---

## 🗺️ Roadmap

- **1:1 voice-only mode** — pair by voice first (text disabled).
- **Report moderation queue** — sort reports for human review + admin panel.
- **Captcha** — light rate-limit/captcha before Find (to stop spam/bots).

---

## 📁 File Tree

```
beautiful-soul/
├── server.js               # express + socket.io bootstrap, /api/health, /api/online, /api/stats, /api/feedback
├── package.json            # npm start, engines node >=22
├── src/
│   ├── db.js               # node:sqlite wrapper (data/bs.db) — bans + reports + feedback tables
│   ├── moderation.js       # abuse-words.txt hot-reload, normalize, contact regex, ban ladder
│   ├── bans.js             # ban check/apply — session-key + IP, escalating count
│   └── pair.js             # socket.io logic: find/cancel/skip queue, msg relay,
│                           #   typing, voice-request/accept/decline/end, rtc-signal relay, report
├── public/
│   ├── index.html          # single-page UI (idle → searching → paired)
│   ├── admin.html          # key-gated admin dashboard
│   ├── css/style.css
│   ├── js/app.js           # client: socket + WebRTC P2P voice + UI state machine
│   ├── js/admin.js         # admin dashboard client (stats polling)
│   └── img/favicon.svg
├── data/
│   └── abuse-words.txt     # moderation word list (hot-reload)
└── test/
    ├── moderation.test.js  # 36 checks
    └── pair.test.js        # 32 checks — E2E (server + DB + socket.io-client)
```

---

**Beautiful Soul** — two new people, two lonely afternoons; maybe talking is easiest when nobody knows anybody's name. 💚