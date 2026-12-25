// The hourly check states the time it AIRS at, in the code's words.
//
// The reading was the code's already (time.ts spokenTimePhrases, dictated by
// prompts/scripts.ts nextHourlyTimeClause), but nothing held it to the air:
//
//  - It was read when the script was WRITTEN. With `djTalkOnlyBetweenTracks`
//    on, the clip then waits for a track boundary, up to
//    PENDING_VOICE_MAX_AGE_MS, so "just gone six" could air at 6:15.
//  - Nobody read the reply. A model that left the time out, or said another
//    one, aired as written.
//
// So the runner dictates the time of the FORECAST air moment, settleTimeCheck
// makes the reply state it, and the stamp below goes with the clip. The queue
// re-voices a waiting clip whose words will not be true at its next boundary
// (Queue.retimePendingTimeCheck) and never airs one whose words are not true
// now (airPendingVoice).
//
// Only English is repaired and re-timed: the phrases are English, and a line in
// another language says the time in words this module cannot find. Such a line
// still gets the forecast and the stamp, so it is dropped, not aired wrong.
//
// Pure; pinned by scripts/time-check.test.ts and time-check-queue.test.ts.

import { spokenDaypartPhrase, spokenTimePhrases, zonedParts } from '../time.js';
import { stripClockSentences } from './clock-phrases.js';

// What a rendered check claims: the dictated wording, and the part of the day
// it was written in (the rest of the line may name it, so a re-time never
// crosses it).
export interface TimeCheckStamp { phrase: string; daypart: string }

// How far past its rounded band a wording may air. The seam forecast is loose
// by about this much, the same figure and reasons as
// LINK_CLOCK_DRIFT_TOLERANCE_SEC (queue/pure.ts). Below the narrowest band
// (five minutes), so the two edges sampled in timePhraseHolds cannot step over
// one.
export const TIME_CHECK_TOLERANCE_MS = 90_000;

function phrasesAt(ms: number): string[] {
  const { hour, minute } = zonedParts(new Date(ms));
  return spokenTimePhrases(hour, minute);
}

export function daypartAt(ms: number): string {
  return spokenDaypartPhrase(zonedParts(new Date(ms)).hour);
}

// Is `phrase` a true thing to say at `atMs`, on the station's clock?
export function timePhraseHolds(phrase: string, atMs: number): boolean {
  return [0, -TIME_CHECK_TOLERANCE_MS, TIME_CHECK_TOLERANCE_MS]
    .some(shift => phrasesAt(atMs + shift).includes(phrase));
}

const NUMBER_WORD = '(?:oh|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|thirteen|fourteen|fifteen'
  + '|sixteen|seventeen|eighteen|nineteen|twenty|thirty|forty|fifty)';
const SAID_DAYPART = '(?:in\\s+the\\s+(?:morning|afternoon|evening)|at\\s+night|this\\s+(?:morning|afternoon|evening)|tonight)';
const DICTATED_DAYPART = /\s+(?:in the (?:morning|afternoon|evening)|at night)/;

// `phrase` as a model says it: any case and spacing, "o'clock" added, the part
// of the day dropped or changed, or minutes put after the hour ("just gone six
// fifteen", "just gone six:15"): all of it is the one time being told.
function saidAs(phrase: string): RegExp {
  const words = (s: string) => s.trim().split(/\s+/)
    .map(w => w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('\\s+');
  const [head, tail = ''] = phrase.split(DICTATED_DAYPART);
  return new RegExp(`(?<![\\p{L}\\p{N}])(?:(?:a|around|about)\\s+)?${words(head)}`
    + `(?::\\d\\d|[\\s-]+${NUMBER_WORD}(?:[\\s-]+${NUMBER_WORD})?(?![\\p{L}\\p{N}]))?(?:\\s+o['’]?\\s?clock)?`
    + `(?:,?\\s+${SAID_DAYPART})?${tail ? `(?:${words(tail).replace(/^,/, ',?')})?` : ''}`
    + `(?![\\p{L}\\p{N}])`, 'giu');
}

const upperFirst = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
const plainCheck = (phrase: string) => `It's ${phrase}.`;

// A word no line holds, for the dictated time while every OTHER time is
// stripped around it. Its case follows the text's: the sentence splitter reads
// a lower-case word after a full stop as the same sentence.
const HELD = 'zqtimezq';

// `script` as it may air: the dictated time in the code's words, and no other.
// A sentence stating another time goes; a script left without the dictated one
// opens with it, plainly. What else the DJ said stays.
export function settleTimeCheck(script: string, phrase: string): string {
  const held = script.replace(saidAs(phrase), m => (/^\p{Lu}/u.test(m) ? upperFirst(HELD) : HELD));
  const rest = stripClockSentences(held);
  if (!new RegExp(HELD, 'i').test(rest)) return `${plainCheck(phrase)} ${rest}`.trim();
  return rest.replace(new RegExp(HELD, 'gi'), m => (m === HELD ? phrase : upperFirst(phrase)));
}

// The same line for a new air moment, or null when it cannot be re-timed: it
// does not carry its phrase word for word (another language), or the part of
// the day has changed under the rest of it. The wording is swapped and nothing
// is written again, so no model is asked the time.
export function retimeCheck(
  text: string, stamp: TimeCheckStamp, atMs: number,
): { text: string; stamp: TimeCheckStamp } | null {
  if (daypartAt(atMs) !== stamp.daypart) return null;
  const phrase = phrasesAt(atMs)[0];
  const next = { phrase, daypart: stamp.daypart };
  let found = false;
  const swapped = [stamp.phrase, upperFirst(stamp.phrase)].reduce((line, old) => {
    if (!line.includes(old)) return line;
    found = true;
    return line.replaceAll(old, old === stamp.phrase ? phrase : upperFirst(phrase));
  }, text);
  if (!found) return null;
  // Said beside the old time, and no longer true beside the new one.
  if (/\btop\s+of\s+the\s+hour\b/i.test(swapped)) return { text: plainCheck(phrase), stamp: next };
  return { text: swapped, stamp: next };
}
