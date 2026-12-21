'use strict';

const fs = require('fs');
const path = require('path');

const ABUSE_WORDS_PATH = path.join(__dirname, '..', 'data', 'abuse-words.txt');

const ABUSE_PENALTY_MINUTES = [10, 20, 40, 80, 160, 1440];
const CONTACT_BAN_MINUTES = 10;

// === CONFIGURABLE: abuse policy ===
// 1st abusive message: blocked with a warning notice only (no ban, room stays open).
// 2nd+ abusive message: real flat ban of ABUSE_BAN_MINUTES, refreshed on every later offense.
const ABUSE_BAN_MINUTES = 60;

// === CONFIGURABLE: sender-only notice texts ===
const NOTICE_ABUSE_WARN = 'Your message was blocked for violating the community guidelines. Sending another abusive message will ban you from messaging for 1 hour.';
const NOTICE_ABUSE_BAN = 'You are banned from messaging for 1 hour due to repeated abusive language.';
const NOTICE_BAN_ACTIVE = 'You are banned from messaging. Remaining time is shown below.';
const NOTICE_CONTACT = 'Your message was blocked: sharing links, phone numbers, or contact details is not allowed here.';
const NOTICE_MARKETING = 'Your message was blocked: promotional or marketing content is not allowed here.';

const ZERO_WIDTH_RE = /[\u200B\u200C\u200D\uFEFF]/g;
const BANGLA_DIGIT_RE = /[\u09E6-\u09EF]/g;
const LEET_MAP = { '0': 'o', '1': 'i', '3': 'e', '5': 's', '@': 'a', '$': 's' };

const THREAT_PATTERNS = [
  /(খুন\s*করব|মেরে\s*ফেলব|মারব|মারতে\s*চাই|হত্যা\s*করব)/,
  /\b(?:i\s+will\s+(?:kill|hit|hurt)|kill\s+you|rape)\b/,
];

const BD_PHONE_RE = /(?:\+?880)[\s-]?\d{10}\b|\b01\d{9}\b|\b01\d{3}[\s-]?\d{6}\b/;
const MERGED_PHONE_RE = /(?:\+?880)\d{10}\b|\b01\d{9}\b/;
const EMAIL_RE = /\b[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}\b/;
const EMAIL_WRITTEN_RE = /\b(?:[a-z0-9._%+-]+\s+)?(?:at\s+)?(?:gmail|yahoo|hotmail|outlook|protonmail)\s*(?:dot|dt)\s*(?:com|net|org|co|me|bd)\b/;
const URL_RE = /(?:https?:\/\/|www\.)\S+|\b[a-z0-9-]+\.(?:com|net|org|me|xyz|io|co|info|bd|top|site|link|online)\b(?:\/[^\s]*)?/;
const SOCIAL_RE = /\b(?:facebook|fb\.com|instagram|whatsapp|wa\.me|telegram|t\.me|imo|messenger|snapchat|wechat)\b/;
const USERNAME_RE = /(?:^|\s)@[a-z0-9_.]{2,}/;

const SHORTENED_URL_RE = /\b(?:bit\.ly|tinyurl\.com|t\.co|goo\.gl|cutt\.ly|is\.gd|rb\.gy|shorturl\.at|rebrand\.ly|tiny\.cc)\b(?:\/\S*)?/;
const DOMAIN_WRITTEN_RE = /\b(?:facebook|instagram|whatsapp|telegram|messenger|google|youtube|twitter|tiktok|snapchat)\s+(?:dot|dt)\s+(?:com|net|org|co|me|bd)\b/;
const INTL_PHONE_RE = /\+\d{1,3}[\s-]?\d{6,13}\b/;
const LONG_DIGIT_RE = /\d{7,}/;

// === CONFIGURABLE: marketing rules ===
// Blocks messages advertising products/services, promoting businesses, asking
// for sales/deals, or obvious marketing language. Patterns are phrase-level on
// purpose: bare words like "offer" or "job" alone must NOT trigger a block.
const MARKETING_PATTERNS = [
  /buy\s+now/i,
  /for\s+sale/i,
  /best\s+price/i,
  /discount/i,
  /\bpromo\b(?:\s*code)?/i,
  /coupon/i,
  /\bcash\s+on\s+delivery\b/i,
  /earn\s+(money|cash)/i,
  /(work|job)\s+(from\s+home|offer)/i,
  /investment/i,
  /\bprofit\b/i,
  /casino|betting|lottery|jackpot|forex/i,
  /\bcrypto\b/i,
  /click\s+(the\s+)?link/i,
  /(subscribe|follow|like)\s+(my|our|this)\s+(page|channel|profile)/i,
  /dm\s+(me\s+)?(to|for)\s+(order|buy)/i,
  /inbox\s+(me\s+)?(for|to)\s+(order|buy|price)/i,
  /\border\s+now\b/i,
  /\b100%\s+(working|guaranteed)\b/i,
  /\bwholesale\b/i,
  /\bdelivery\s+available\b/i,
  /\bhome\s+delivery\b/i,
  /\bsale\b.*\bprice\b/i,
  /\bfree\s+gift\b/i,
];

let abuseWords = [];

function stripZeroWidth(text) {
  return text.replace(ZERO_WIDTH_RE, '');
}

function toAsciiDigits(text) {
  return text.replace(BANGLA_DIGIT_RE, (ch) => String(ch.charCodeAt(0) - 0x09e6));
}

function collapse(text) {
  return text.replace(/\s+/g, ' ').trim();
}

function reloadAbuseWords() {
  let raw = '';
  try {
    raw = fs.readFileSync(ABUSE_WORDS_PATH, 'utf8');
  } catch (err) {
    if (abuseWords.length) return abuseWords.slice();
    raw = '';
  }
  const seen = new Set();
  const words = [];
  for (const line of raw.replace(/^\uFEFF/, '').split(/\r?\n/)) {
    const word = stripZeroWidth(line).trim().toLowerCase();
    if (!word || word.startsWith('#') || seen.has(word)) continue;
    seen.add(word);
    words.push(word);
  }
  abuseWords = words;
  return abuseWords;
}

function getAbuseWords() {
  return abuseWords.slice();
}

function normalizeText(text) {
  if (typeof text !== 'string' || !text) return '';
  let s = stripZeroWidth(text).toLowerCase();
  s = s.replace(/[0135@$]/g, (ch) => LEET_MAP[ch]);
  s = toAsciiDigits(s);
  return collapse(s);
}

function softNormalize(text) {
  if (typeof text !== 'string' || !text) return '';
  return collapse(toAsciiDigits(stripZeroWidth(text).toLowerCase()));
}

function isAsciiWord(word) {
  return /^[a-z0-9]+$/.test(word);
}

function escapeRe(s) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function checkAbuse(text) {
  const normalized = normalizeText(text);
  const hits = new Set();
  if (normalized) {
    for (const word of abuseWords) {
      const hit = isAsciiWord(word)
        ? new RegExp('\\b' + escapeRe(word) + '\\b').test(normalized)
        : normalized.includes(word);
      if (hit) hits.add(word);
    }
    for (const pattern of THREAT_PATTERNS) {
      const m = pattern.exec(normalized);
      if (m) hits.add('threat:' + m[0].trim());
    }
  }
  const matched = Array.from(hits);
  return { abuse: matched.length > 0, matched };
}

function checkContact(text) {
  const t = softNormalize(text);
  const types = [];
  if (t) {
    const merged = t.replace(/(?<=\d)[\s.\-]+(?=\d)/g, '');
    if (BD_PHONE_RE.test(t) || MERGED_PHONE_RE.test(merged) || INTL_PHONE_RE.test(merged) || LONG_DIGIT_RE.test(merged)) types.push('phone');
    if (EMAIL_RE.test(t) || EMAIL_WRITTEN_RE.test(t)) types.push('email');
    if (URL_RE.test(t) || SHORTENED_URL_RE.test(t) || DOMAIN_WRITTEN_RE.test(t)) types.push('url');
    if (SOCIAL_RE.test(t) || t.includes('ইনবক্স')) types.push('social');
    if (USERNAME_RE.test(t)) types.push('username');
  }
  return { contact: types.length > 0, types };
}

function checkMarketing(text) {
  const t = softNormalize(text);
  const matched = [];
  if (t) {
    for (const pattern of MARKETING_PATTERNS) {
      const m = pattern.exec(t);
      if (m) matched.push(m[0].trim());
    }
  }
  return { marketing: matched.length > 0, matched };
}

function penaltyMinutes(count) {
  const n = Number(count);
  const idx = Number.isFinite(n)
    ? Math.min(Math.max(Math.floor(n), 0), ABUSE_PENALTY_MINUTES.length - 1)
    : 0;
  return ABUSE_PENALTY_MINUTES[idx];
}

reloadAbuseWords();

// Live-reload data/abuse-words.txt without server restart
fs.watchFile(ABUSE_WORDS_PATH, { interval: 3000 }, (curr, prev) => {
  if (curr.mtimeMs !== prev.mtimeMs) reloadAbuseWords();
});

module.exports = {
  ABUSE_WORDS_PATH,
  ABUSE_PENALTY_MINUTES,
  CONTACT_BAN_MINUTES,
  ABUSE_BAN_MINUTES,
  THREAT_PATTERNS,
  MARKETING_PATTERNS,
  NOTICE_ABUSE_WARN,
  NOTICE_ABUSE_BAN,
  NOTICE_BAN_ACTIVE,
  NOTICE_CONTACT,
  NOTICE_MARKETING,
  reloadAbuseWords,
  getAbuseWords,
  normalizeText,
  checkAbuse,
  checkContact,
  checkMarketing,
  penaltyMinutes,
};
