'use strict';

const fs = require('fs');
const path = require('path');

const {
  normalizeText,
  checkAbuse,
  checkContact,
  reloadAbuseWords,
  getAbuseWords,
  penaltyMinutes,
  ABUSE_PENALTY_MINUTES,
  CONTACT_BAN_MINUTES,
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

assertEq('ABUSE_PENALTY_MINUTES ladder', ABUSE_PENALTY_MINUTES, [10, 20, 40, 80, 160, 1440]);
assertEq('penaltyMinutes(0)', penaltyMinutes(0), 10);
assertEq('penaltyMinutes(1)', penaltyMinutes(1), 20);
assertEq('penaltyMinutes(2)', penaltyMinutes(2), 40);
assertEq('penaltyMinutes(3)', penaltyMinutes(3), 80);
assertEq('penaltyMinutes(4)', penaltyMinutes(4), 160);
assertEq('penaltyMinutes(5)', penaltyMinutes(5), 1440);
assertEq('penaltyMinutes(9) capped', penaltyMinutes(9), 1440);
assertEq('CONTACT_BAN_MINUTES', CONTACT_BAN_MINUTES, 10);

console.log('\n' + passCount + ' passed, ' + failCount + ' failed');
if (failCount > 0) {
  console.log('Failed checks:');
  for (const f of failed) console.log(' - ' + f);
  process.exit(1);
}
process.exit(0);