# 💚 Beautiful Soul — নতুন কারো সাথে ভয়েসে কথা, কোনো লগইন নেই

**Beautiful Soul** একটা anonymous chat + voice প্ল্যাটফর্ম। ধারণাটা এক লাইনে: **কোনো লগইন নেই, কোনো রেজিস্ট্রেশন নেই — সাইটে ঢুকেই "কাউকে খুঁজুন" চাপুন, সাথে সাথেই নতুন কারো সাথে পেয়ার হয়ে যাবেন।**

> In English: an anonymous, login-free platform where two random people get paired instantly — text chat plus real-time voice calls over WebRTC (peer-to-peer). No names, no accounts, no phone numbers. When you are done, hit **⏭ পরের Beautiful Soul** (next person) and meet someone else.

---

## ✨ ধারণা — Concept

- **কোনো লগইন/রেজিস্ট্রেশন নেই** — পেজ খুললেই আছেন। ব্রাউজার প্রথমবার ঢুকলে একটা র‍্যান্ডম anonymous session key (32-hex) তৈরি হয় `localStorage`-এ; এটাই আপনার একমাত্র "আইডেন্টিটি"।
- **সাথে সাথেই নতুন কারো সাথে পেয়ার** — "কাউকে খুঁজুন" চাপলে সার্ভারের waiting queue-তে ঢুকেন; অন্য কেউ অপেক্ষা করছে হলে দুজনে সাথে সাথে একটা private room-এ পেয়ার হন।
- **টেক্সট চ্যাট + ভয়েস কল** — টেক্সট socket.io দিয়ে real-time; ভয়েস কল **WebRTC P2P** (mic audio সরাসরি দুই ব্রাউজারের মধ্যে যায়, সার্ভার দিয়ে নয়) — সার্ভার শুধু কানেকশন setup-এর signal (offer/answer/candidate) রিলে করে।
- **⏭ পরের Beautiful Soul button** — বর্তমান পার্টনার ছেড়ে সাথে সাথে নতুন কারো খোঁজা শুরু হয়; উল্টো দিকে পার্টনার "আপনার পার্টনার চলে গেছে" দেখে idle-এ ফিরে যায়।
- **Anonymous session** — পেয়ার ভাঙলে বা ট্যাব বন্ধ করলে কিছুই থাকে না; একই ব্রাউজারে ফিরে এলে একই session key-তে আবার শুরু (ব্যান-হিসাব ধরে রাখার জন্যই শুধু কীটা আছে)।

## 🚀 চালানো — How to Run

```bash
# Node.js 22+ লাগবে (package.json-এ "engines": { "node": ">=22" })
npm install   # নতুন মেশিনে একবার
npm start     # → http://localhost:3000
```

- `PORT` env দিলে সেটা ব্যবহার হবে; না দিলে 3000।
- ডেটাবেস `data/bs.db` (SQLite, `node:sqlite`) প্রথম চালালে অটো তৈরি হয় — এখানে শুধু ban-key আর report সেভ হয় (নিচে মডারেশন দেখুন)।

---

## 🧪 টেস্ট গাইড — ২ জন / ২ মোবাইল

### (ক) একই PC-তে দুই window

1. **Window-1:** `http://localhost:3000` → **কাউকে খুঁজুন** চাপুন → "খোঁজা হচ্ছে…" দেখা যাবে।
2. **Window-2:** একই কাজ করুন → দুই উইন্ডোই সাথে সাথে পেয়ার হবে (header-এ অনলাইন কাউন্ট ২ দেখাবে)।
3. **টেক্সট চ্যাট** ঠিকঠাক কাজ করবে — মেসেজ, typing indicator দুই দিকেই পরীক্ষা করুন।
4. **ভয়েস:** এক উইন্ডোতে 🎙️ ভয়েস বাটন চাপুন → অন্য উইন্ডোতে ইনকামিং কল মডাল আসবে → **গ্রহণ** করলে কানেক্ট হবে।
5. ⚠️ **সতর্কতা:** একই PC-র দুই window-এ একই mic শেয়ার হয়, তাই ভয়েসে **echo/feedback হবে** — এটা bug না। ভয়েস ঠিক আছে কিনা বুঝতে headphone ব্যবহার করুন, বা নিচের (খ) পদ্ধতি দুটো ডিভাইসে টেস্ট করুন।

### (খ) PC + মোবাইল / ২ মোবাইল — একই WiFi

1. PC-তে `ipconfig` চালান → **Wireless LAN adapter Wi-Fi → IPv4 Address** খুঁজুন (যেমন `192.168.0.105`)।
2. মোবাইল ব্রাউজারে খুলুন: `http://192.168.0.105:3000` (PC-র IP বসান) — PC আর মোবাইল **একই WiFi**-তে থাকতে হবে।
3. ✅ **TEXT চ্যাট কাজ করবে** ঠিকঠাক।
4. ❌ **কিন্তু VOICE এর জন্য মোবাইল Chrome http-তে mic দেবে না** — `getUserMedia` শুধু **secure context** (HTTPS/localhost)-এ চলে। ২টা সমাধান:

   - **(i) Chrome flag (মোবাইলে):** মোবাইল Chrome-এ `chrome://flags/#unsafely-treat-insecure-origin-as-secure` খুলুন → বক্সে PC-র origin (`http://192.168.0.105:3000`) যোগ করুন → **Enabled** → **Relaunch**। এরপর ওই address-এ mic কাজ করবে।
   - **(ii) সবচেয়ে সহজ:** Render/Railway-এ **ফ্রি deploy** করুন (নিচে ডেপ্লয় সেকশন) — auto-HTTPS পাবেন, তারপর **২টা ফোন থেকেই** deployed URL-এ ভয়েস টেস্ট করুন। এটাই recommended।

### (গ) mic permission

দুই ডিভাইসেই ভয়েস কলের সময় ব্রাউজার **mic permission prompt** দেবে — **Allow** করতে হবে; deny করলে কল কানেক্ট হবে না।

### (ঘ) echo এড়াতে

**headphone/earphone ব্যবহার করলে echo হবে না** — স্পিকারে খেললে mic-এ ফিরে আসে। বিশেষ করে (ক)-এর same-PC টেস্টে headphone নিতেই ভালো।

### মডারেশন টেস্ট

মেসেজে গালি (`data/abuse-words.txt`-এর কোনো শব্দ) লিখলে পার্টনার কিছুই দেখবে না; sender-এর সাথে সাথে ban overlay + কাউন্টডাউন আসবে।

### অটোমেটেড টেস্ট

```bash
node test/moderation.test.js   # ৩৬ pass — abuse words, normalize, contact block, ban ladder
node test/pair.test.js         # ২৩ pass — নিজে সার্ভার+DB বুট করে পুরো pair/voice/report ফ্লো
```

---

## 🛡️ মডারেশন — Moderation

- **Abuse word list:** `data/abuse-words.txt` — প্রতি লাইনে একটি শব্দ, `#` দিয়ে comment। **Hot-reload:** ফাইল সেভ করলেই সার্ভার নতুন করে পড়ে নেয় (`fs.watchFile`), রিস্টার্ট লাগে না। লিস্টে ইংরেজি + বাংলা শব্দ, threat pattern (`খুন করব`, `kill you`), leet-map (`1d10t` → `idiot`), বাংলা ডিজিট normalize, zero-width strip — সব আছে।
- **Report → ৫ মিনিট ব্যান:** পার্টনার report করলে অভিযোগপ্রাপ্ত পক্ষ সাথে সাথে **৫ মিনিটের জন্য** ব্যান হয় — পেয়ার ভেঙে যায়, নতুন "কাউকে খুঁজুন"-ও ব্লকড। Report row DB-তে persist হয়।
- **Contact blocking:** ফোন নম্বর (`017…`, `+880…`), ইমেইল (`gmail dot com`-সহ), URL, সোশ্যাল মিডিয়া (facebook/whatsapp/telegram/`@username`) ধরা পড়লে ১০ মিনিট ব্লক — মেসেজ পার্টনারের কাছে যায় না।
- **Escalating ban ladder:** অশালীন ভাষা ধরা পড়লে মেসেজ কখনোই ডেলিভার হয় না, পেয়ার সাথে সাথে ভেঙে যায়, আর sender ban পায় **প্রতি session-এ ক্রমান্বয়ে: ১০ → ২০ → ৪০ → ৮০ → ১৬০ মিনিট → ২৪ ঘণ্টা (1440)**। এরপর ২৪ ঘণ্টাতেই কেটে যায়। Ban হয় **session-key এবং IP দুটোতেই** — নতুন ট্যাব খুললেও একই ব্রাউজার ব্লকড, নতুন ব্রাউজার হলেও একই IP ব্লকড।
- **Privacy by design — বার্তা কোথাও সেভ হয় না:** কোনো মেসেজ, কোনো কথোপকথন, কোনো পরিচয় — কোথাও persist করা হয় না। DB-তে শুধু দুটো জিনিস সেভ হয়: **ban-key** (anonymous session-key/IP + শাস্তির সময়, `bans` টেবিল) এবং **report** (anonymous session-key + কারণ, `reports` টেবিল)।

---

## ☁️ ডেপ্লয় — Deploy (Render / Railway)

| সেটিং | মান |
|---|---|
| Build command | *(খালি — blank)* |
| Start command | `npm start` |
| `PORT` | অটো (কোড `process.env.PORT` পড়ে; না থাকলে 3000) |
| Node version | **>= 22** (`engines` সেট করা আছে — Render-এ Environment → Node, Railway-তে `NODE_VERSION=22`) |
| HTTPS | অটো — Render/Railway ফ্রি TLS দেয়, আলাদা কনফিগ লাগে না |

- **⚠️ HTTPS বাধ্যতামূলক ভয়েসের জন্য:** `getUserMedia` শুধু secure context-এ কাজ করে — deploy করা সাইটে ভয়েস চালাতে হলে অবশ্যই HTTPS দরকার (Render/Railway-তে এটা ডিফল্ট)। আর এ কারণেই ২ মোবাইলে ভয়েস টেস্টের সবচেয়ে সহজ পথ (উপরে টেস্ট গাইড (খ)) একটা ফ্রি deploy।
- **⚠️ TURN দরকার হতে পারে:** ভয়েস WebRTC P2P — দুই ব্রাউজার একে অপরকে সরাসরি খুঁজে পেতে **public STUN** দেওয়া আছে `public/js/app.js`-এ (`setupPC()`-এর `iceServers`: Google STUN)। এতে বেশিরভাগ কানেকশন হয়ে যায়, তবে কড়া NAT/firewall-এর পেছনে কানেকশন **fail** হতে পারে। সে ক্ষেত্রে **TURN সার্ভার** যোগ করতে হবে।
- **ফ্রি TURN কোথায় যোগ করবেন:** [metered.ca](https://www.metered.ca/tools/openrelay/) (OpenRelay) থেকে ফ্রি credential নিন, তারপর `public/js/app.js`-এ `setupPC()` ফাংশনের `iceServers` অ্যারেতে এমনভাবে যোগ করুন:

```js
pc = new RTCPeerConnection({
  iceServers: [
    { urls: ['stun:stun.l.google.com:19302', 'stun:stun1.l.google.com:19302'] },
    { urls: 'turn:standard.relay.metered.ca:80', username: 'YOUR_USER', credential: 'YOUR_PASS' },
    { urls: 'turn:standard.relay.metered.ca:443', username: 'YOUR_USER', credential: 'YOUR_PASS' },
    { urls: 'turns:standard.relay.metered.ca:443?transport=tcp', username: 'YOUR_USER', credential: 'YOUR_PASS' }
  ]
});
```

- সার্ভার নিজে **stateless-ish** — মেমরিতে শুধু লাইভ queue/pairs; `data/bs.db` হারালেও শুধু পুরনো ban/report হারাবেন, অ্যাপ ঠিকঠাক চলবে।

## 🛠️ Admin Dashboard (/admin)

- Open **`/admin`** on your deployed site (for example `https://beautiful-soul.onrender.com/admin`) and enter the **ADMIN_KEY** when asked.
- The key lives in **Render Dashboard → your service → Environment** — `render.yaml` auto-generates `ADMIN_KEY` on the first deploy, and Render shows its value there.
- It shows: live online count, active pairs, totals (sessions, pairs, messages, calls, voice minutes, reports), the last 20 reports, currently active bans with remaining time, and the top 10 sessions by message count. The page auto-refreshes every 5 seconds.
- Read-only and key-gated — the key is sent as an `x-admin-key` header and compared with a timing-safe hash on the server. Nothing identifying is exposed: session and ban keys are masked to their first 8 characters.

---

---

## 🔒 Privacy Stance — গোপনীয়তার অবস্থান

- **কোনো অ্যাকাউন্ট নেই, নাম নেই, নম্বর নেই, ইমেইল নেই** — কিছুই জিজ্ঞেস করা হয় না।
- আপনার একমাত্র আইডেন্টিটি একটা **anonymous session key** (র‍্যান্ডম 32-hex), যেটা আপনার ব্রাউজারেই থাকে (`localStorage`)।
- চ্যাট মেসেজ **সার্ভারে কোথাও জমা হয় না** — প্রতি মেসেজ সার্ভার শুধু রিলে করে, পরে ভুলে যায়। ভয়েস অডিও **সার্ভারে আসেই না** (P2P)।
- DB-তে সেভ হয় শুধু: ban-key (ব্লক ধরে রাখতে) আর report (অভিযোগ)। এতেও কোনো নাম/যোগাযোগ নেই — শুধু র‍্যান্ডম key।
- তবু সাবধানতা: চ্যাটে নিজের ফোন/ঠিকানা দেওয়া ঝুঁকিপূর্ণ — অ্যানোনিমাস থাকার পরামর্শ দেয়। ১৮+ • সম্মানজনক থাকুন।

---

## 💰 Monetization Ideas (ভবিষ্যৎ)

- **Voice-minutes premium:** ফ্রি-তে দিনে সীমিত ভয়েস-মিনিট, premium-এ unlimited + HD audio।
- **Landing ads:** শুধু ল্যান্ডিং/idle স্ক্রিনে বিজ্ঞাপন — চ্যাট/কলের ভেতরে কখনো নয়।
- **Verified tier:** ঐচ্ছিক (এখনও anonymous) verified ব্যাজ — ছোট একটা চ্যালেঞ্জ/অ্যাপ-রেটিং দিয়ে; সাপোর্টার স্টাইল।

---

## 🗺️ Roadmap

- **Gender/interest filter** — কার সাথে পেয়ার হতে চান তা বাছাই (ঐচ্ছিক)।
- **1:1 voice-only mode** — প্রথমেই শুধু ভয়েসে পেয়ার (টেক্সট বন্ধ)।
- **Report moderation queue** — report গুলো human review-র জন্য সাজানো + admin panel।
- **Captcha** — find চাপার আগে হালকা rate-limit/captcha (spam/bot ঠেকাতে)।

---

## 📁 File Tree

```
beautiful-soul/
├── server.js               # express + socket.io bootstrap, /api/health, /api/online
├── package.json            # npm start, engines node >=22
├── src/
│   ├── db.js               # node:sqlite wrapper (data/bs.db) — bans + reports টেবিল
│   ├── moderation.js       # abuse-words.txt hot-reload, normalize, contact regex, ban ladder
│   ├── bans.js             # ban check/apply — session-key + IP, escalating count
│   └── pair.js             # socket.io logic: find/cancel/skip queue, msg relay,
│                           #   typing, voice-request/accept/decline/end, rtc-signal relay, report
├── public/
│   ├── index.html          # single-page UI (idle → searching → paired)
│   ├── css/style.css
│   ├── js/app.js           # client: socket + WebRTC P2P voice + UI state machine
│   └── img/favicon.svg
├── data/
│   └── abuse-words.txt     # মডারেশন শব্দ-লিস্ট (hot-reload)
└── test/
    ├── moderation.test.js  # ৩৬ checks
    └── pair.test.js        # ২৩ checks — E2E (server + DB + socket.io-client)
```

---

**Beautiful Soul** — নতুন দুজন মানুষ, দুটো নিঃসঙ্গ বিকেল; কথাটা হয়তো তাই সবচেয়ে সহজ হয় যখন কেউ কারো নাম জানে না। 💚