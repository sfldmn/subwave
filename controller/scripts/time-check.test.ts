// The time a check states is the code's, and true when it airs
// (broadcast/time-check.ts). The queue's half is time-check-queue.test.ts.
import assert from 'node:assert/strict';
import test, { afterEach } from 'node:test';
import { setStationTimezone, spokenTimePhrases } from '../src/time.js';
import { daypartAt, retimeCheck, settleTimeCheck, timePhraseHolds } from '../src/broadcast/time-check.js';

afterEach(() => setStationTimezone(''));

const SIX = 'just gone six in the evening';

test('a line that says the dictated time keeps its own words', () => {
  assert.equal(settleTimeCheck(`Well now, it's ${SIX}, and the kettle is on.`, SIX),
    `Well now, it's ${SIX}, and the kettle is on.`);
  assert.equal(settleTimeCheck('Just gone six in the evening. Stay close.', SIX),
    'Just gone six in the evening. Stay close.');
});

test('a near miss is put in the dictated words', () => {
  for (const said of ['just gone six', "just gone six o'clock", 'just gone six in the morning', 'just gone six this evening',
    'just gone six fifteen', 'just gone six:15']) {
    assert.equal(settleTimeCheck(`It's ${said}, friends.`, SIX), `It's ${SIX}, friends.`, said);
  }
});

test('a line with no time gets it', () => {
  assert.equal(settleTimeCheck('Good to have you here on a Monday.', SIX),
    `It's ${SIX}. Good to have you here on a Monday.`);
  assert.equal(settleTimeCheck('', SIX), `It's ${SIX}.`);
});

test('another time never survives, alone or beside the right one', () => {
  assert.equal(settleTimeCheck("It's half past eight. Good to have you here.", SIX),
    `It's ${SIX}. Good to have you here.`);
  assert.equal(settleTimeCheck(`It's ${SIX}. That's 18:20 on the clock. Stay close.`, SIX),
    `It's ${SIX}. Stay close.`);
});

test('every wording of every minute settles to itself, once', () => {
  for (let m = 0; m < 1440; m++) {
    for (const phrase of spokenTimePhrases(Math.floor(m / 60), m % 60)) {
      const line = `It's ${phrase}, and here we are.`;
      assert.equal(settleTimeCheck(line, phrase), line, `${m}`);
      assert.equal(settleTimeCheck('Here we are.', phrase), `It's ${phrase}. Here we are.`);
    }
  }
});

test('a wording holds through its band, with slack for the seam, and no further', () => {
  setStationTimezone('UTC');
  const at = (t: string) => Date.parse(`2026-06-01T${t}Z`);
  assert.equal(timePhraseHolds(SIX, at('18:00:00')), true);
  assert.equal(timePhraseHolds(SIX, at('18:04:59')), true);
  assert.equal(timePhraseHolds(SIX, at('18:06:00')), true, 'a minute past the band');
  assert.equal(timePhraseHolds(SIX, at('18:07:00')), false);
  assert.equal(timePhraseHolds(SIX, at('17:58:00')), false);
  assert.equal(timePhraseHolds(SIX, at('06:00:00')), false, 'the other six');
});

test('the station zone decides, not the host: half-hour zones and DST', () => {
  const instant = Date.parse('2026-06-01T12:30:00Z');
  setStationTimezone('Asia/Kolkata');
  assert.equal(timePhraseHolds(SIX, instant), true);
  assert.equal(daypartAt(instant), 'in the evening');
  setStationTimezone('America/New_York');
  assert.equal(timePhraseHolds(SIX, instant), false);
  assert.equal(timePhraseHolds('half past eight in the morning', instant), true);
  // Clocks go forward at 07:00Z on 8 March 2026: 01:58 is followed by 03:00.
  const line = { phrase: 'coming up on two in the morning', daypart: 'in the morning' };
  assert.deepEqual(retimeCheck(`It's ${line.phrase}.`, line, Date.parse('2026-03-08T07:01:00Z')),
    { text: "It's just gone three in the morning.", stamp: { phrase: 'just gone three in the morning', daypart: 'in the morning' } });
});

test('a later air moment swaps the time and nothing else', () => {
  setStationTimezone('UTC');
  const stamp = { phrase: SIX, daypart: 'in the evening' };
  const later = Date.parse('2026-06-01T18:11:00Z');
  assert.equal(retimeCheck(`It's ${SIX}, and the kettle is on.`, stamp, later)?.text,
    "It's just after six in the evening, and the kettle is on.");
  assert.equal(retimeCheck('Just gone six in the evening. Stay close.', stamp, later)?.text,
    'Just after six in the evening. Stay close.');
  assert.equal(retimeCheck(`Top of the hour, ${SIX}.`, stamp, later)?.text, "It's just after six in the evening.");
});

test('no re-time without the phrase to swap, or across a part of the day', () => {
  setStationTimezone('UTC');
  const stamp = { phrase: SIX, daypart: 'in the evening' };
  assert.equal(retimeCheck('Es ist gerade sechs Uhr abends.', stamp, Date.parse('2026-06-01T18:11:00Z')), null);
  assert.equal(retimeCheck(`It's ${SIX}.`, stamp, Date.parse('2026-06-01T22:05:00Z')), null);
});
