'use strict';

const fs = require('fs');
const path = require('path');

const {
  normalizeText,
  checkAbuse,
  checkContact,
  checkMarketing,
  reloadAbuseWords,
  penaltyMinutes,
  getAbuseWords,
  ABUSE_PENALTY_MINUTES,
  CONTACT_BAN_MINUTES,
  ABUSE_BAN_MINUTES,
  MARKETING_PATTERNS,
  NOTICE_ABUSE_WARN,
  NOTICE_ABUSE_BAN,
  NOTICE_BAN_ACTIVE,
  NOTICE_CONTACT,
  NOTICE_MARKETING,
} = require('../src/moderation.js');

let passCount = 0;
let failCount = 0;
const failed = [];

function report(name, ok, detail) {
  if (ok) {
    passCount += 1;
  } else {
    failCount += 1;
    failed.push(name + (detail ? ' -> ' + detail : ''));
  }
  console.log((ok ? 'PASS' : 'FAIL') + '  ' + name + (ok ? '' : '  [' + (detail || '') + ']'));
}

function assertEq(name, actual, expected) {
  const a = JSON.stringify(actual);
  const e = JSON.stringify(expected);
  report(name, a === e, 'expected ' + e + ', got ' + a);
}

const wordsPath = path.join(__dirname, '..', 'data', 'abuse-words.txt');
const fileLines = fs
  .readFileSync(wordsPath, 'utf8')
  .replace(/^\uFEFF/, '')
  .split(/\r?\n/)
  .map((l) => l.trim());
const fileWords = fileLines.filter((l) => l && !l.startsWith('#')).map((l) => l.toLowerCase());

report('abuse-words.txt: first 3 lines are # comments', fileLines.slice(0, 3).every((l) => l.startsWith('#')));
report('abuse-words.txt: at least 12 starter terms', fileWords.length >= 12, 'got ' + fileWords.length);
assertEq('abuse-words.txt: require-time load matches file', getAbuseWords(), fileWords);
assertEq('reloadAbuseWords() re-reads the file', reloadAbuseWords(), fileWords);

assertEq('normalizeText: lowercase + collapse whitespace', normalizeText('Tui   KUTTA'), 'tui kutta');
assertEq('normalizeText: strips zero-width chars', normalizeText('ku\u200Btta\u200Cx\u200Dy\uFEFFz'), 'kuttaxyz');
assertEq('normalizeText: bangla digits to ascii', normalizeText('বয়স ২৩'), 'বয়স 23');
assertEq('normalizeText: leet map', normalizeText('1d10t'), 'idiot');
assertEq('normalizeText: leet map 2', normalizeText('0v3r $t@r'), 'over star');

const starter = getAbuseWords()[0];
const rStarter = checkAbuse('tui ekta ' + starter);
report('abuse: starter word in sentence ("tui ekta ' + starter + '")', rStarter.abuse === true && rStarter.matched.includes(starter), JSON.stringify(rStarter));

const rThreat = checkAbuse('আমি তোকে মারব');
report('abuse: bangla threat ("আমি তোকে মারব")', rThreat.abuse === true && rThreat.matched.length > 0, JSON.stringify(rThreat));

const rLeet = checkAbuse('tui 1d10t');
report('abuse: leet ("tui 1d10t" normalizes to idiot)', rLeet.abuse === true && rLeet.matched.includes('idiot'), JSON.stringify(rLeet));

const rThreatEn = checkAbuse('i will kill you');
report('abuse: english threat ("i will kill you")', rThreatEn.abuse === true, JSON.stringify(rThreatEn));

for (const msg of ['আজ কেমন আছো?', 'amar boyos 23', 'hello friend']) {
  const r = checkAbuse(msg);
  report('not abuse: "' + msg + '"', r.abuse === false && r.matched.length === 0, JSON.stringify(r));
}

const contactCases = [
  ['01712345678', 'phone'],
  ['+8801712345678', 'phone'],
  ['০১৮১২-৩৪৫৬৭৮', 'phone'],
  ['amar gmail dot com', 'email'],
  ['facebook.com/xyz', 'url'],
  ['@some_user', 'username'],
  ['whatsapp e deo', 'social'],
  ['https://t.me/foo', 'url'],
];
for (const [msg, type] of contactCases) {
  const r = checkContact(msg);
  report('contact: "' + msg + '"', r.contact === true && r.types.includes(type), JSON.stringify(r));
}

for (const msg of ['আমি ৩ বছর ধরে ঢাকায় আছি', 'call me after 8 at home', 'বয়স ২৩']) {
  const r = checkContact(msg);
  report('not contact: "' + msg + '"', r.contact === false && r.types.length === 0, JSON.stringify(r));
}
const contactCases2 = [
  ['@username', 'username'],
  ['ping me @user_name', 'username'],
  ['check bit.ly/x', 'url'],
  ['see tinyurl.com/abc', 'url'],
  ['open t.co/xyz', 'url'],
  ['short link shorturl.at/abcd', 'url'],
  ['track rb.gy/xyz1', 'url'],
  ['go rebrand.ly/page', 'url'],
  ['tiny.cc/abc123', 'url'],
  ['is.gd/xyz', 'url'],
  ['cutt.ly/abcd', 'url'],
  ['goo.gl/maps', 'url'],
  ['wa.me/8801712345678', 'url'],
  ['api.whatsapp.com/send', 'url'],
  ['facebook.com/profile.php?id=123', 'url'],
  ['instagram.com/pages/foo', 'url'],
  ['fb.com/somepage', 'url'],
  ['facebook dot com/profile', 'url'],
  ['google dot com search', 'url'],
  ['+880 1712-345678', 'phone'],
  ['+1 4155551234', 'phone'],
  ['+44 7700900123', 'phone'],
  ['my number is 01712 345 678', 'phone'],
  ['call 01712-345678', 'phone'],
  ['id 1234567', 'phone'],
];
for (const [msg, type] of contactCases2) {
  const r = checkContact(msg);
  report('contact ext: "' + msg + '"', r.contact === true && r.types.includes(type), JSON.stringify(r));
}

for (const msg of ['call me at 5pm', 'I am 20 years old', 'the year 2026 was great', 'I have 1600 taka', 'meeting at 10:30 tomorrow', 'we met in 1995']) {
  const r = checkContact(msg);
  report('not contact ext: "' + msg + '"', r.contact === false && r.types.length === 0, JSON.stringify(r));
}

const marketingPositive = [
  'Buy now, best price!',
  'big discount today only',
  'use promo code SAVE10',
  'we run a promo this week',
  'grab a coupon here',
  'cash on delivery available',
  'earn money from home',
  'earn cash daily',
  'this is a job offer, work from home',
  'best investment plan',
  'huge profit guaranteed',
  'casino betting site',
  'crypto trading group',
  'click the link below',
  'follow my page for deals',
  'subscribe my channel',
  'dm me to order',
  'inbox me for price',
  'order now limited stock',
  '100% working method',
  '100% guaranteed income',
  'wholesale supply available',
  'delivery available nationwide',
  'home delivery in dhaka',
  'summer sale best price',
  'free gift for first 100 customers',
  'car for sale',
];
for (const msg of marketingPositive) {
  const r = checkMarketing(msg);
  report('marketing: "' + msg + '"', r.marketing === true && r.matched.length > 0, JSON.stringify(r));
}

const marketingNegative = [
  'I can offer you advice',
  'I got a new job last week',
  'hello there friend',
  'I like this song a lot',
  'my work is busy today',
  'congrats on the promotion',
];
for (const msg of marketingNegative) {
  const r = checkMarketing(msg);
  report('not marketing: "' + msg + '"', r.marketing === false && r.matched.length === 0, JSON.stringify(r));
}

assertEq('ABUSE_PENALTY_MINUTES legacy export unchanged', ABUSE_PENALTY_MINUTES, [10, 20, 40, 80, 160, 1440]);
report('penaltyMinutes: legacy API still callable (unused by new policy)', penaltyMinutes(0) === 10 && penaltyMinutes(9) === 1440);
assertEq('ABUSE_BAN_MINUTES is 1 hour', ABUSE_BAN_MINUTES, 60);
assertEq('CONTACT_BAN_MINUTES', CONTACT_BAN_MINUTES, 10);
assertEq('NOTICE_ABUSE_WARN verbatim', NOTICE_ABUSE_WARN, 'Your message was blocked for violating the community guidelines. Sending another abusive message will ban you from messaging for 1 hour.');
assertEq('NOTICE_ABUSE_BAN verbatim', NOTICE_ABUSE_BAN, 'You are banned from messaging for 1 hour due to repeated abusive language.');
assertEq('NOTICE_BAN_ACTIVE verbatim', NOTICE_BAN_ACTIVE, 'You are banned from messaging. Remaining time is shown below.');
assertEq('NOTICE_CONTACT verbatim', NOTICE_CONTACT, 'Your message was blocked: sharing links, phone numbers, or contact details is not allowed here.');
assertEq('NOTICE_MARKETING verbatim', NOTICE_MARKETING, 'Your message was blocked: promotional or marketing content is not allowed here.');
report('MARKETING_PATTERNS: configurable list present with 24 entries', Array.isArray(MARKETING_PATTERNS) && MARKETING_PATTERNS.length === 24, 'got ' + MARKETING_PATTERNS.length);

console.log('\n' + passCount + ' passed, ' + failCount + ' failed');
if (failCount > 0) {
  console.log('Failed checks:');
  for (const f of failed) console.log(' - ' + f);
  process.exit(1);
}
process.exit(0);