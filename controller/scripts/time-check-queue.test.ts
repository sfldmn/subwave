// A time check waiting for a track boundary (#1485 placement) airs with the
// time of the boundary it takes. runHourlyCheck runs whole, against a stubbed
// model and renderer, on a mocked clock; the pure half is time-check.test.ts.
import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test, { after, beforeEach, mock } from 'node:test';
import { chatCompletionResponse } from './test-utils/llm.js';
import { createTempDir, removeTempDir } from './test-utils/temp-dir.js';

const root = createTempDir(join(tmpdir(), 'subwave-time-check-'));
process.env.STATE_DIR = root;

const settings = await import('../src/settings.js');
const { queue } = await import('../src/broadcast/queue.js');
const { runHourlyCheck } = await import('../src/broadcast/scheduler.js');
const { withTalkAir } = await import('../src/broadcast/talk-air.js');

await settings.update({
  timezone: 'Asia/Kolkata',
  djTalkOnlyBetweenTracks: true,
  llm: { provider: 'openai-compatible', model: 'fixture-model', baseUrl: 'http://127.0.0.1:9/v1', fallback: { enabled: false } },
} as never);

// 18:00 in Kolkata is 12:30 on a UTC host.
const SIX = Date.parse('2026-06-01T12:30:00Z');
const MIN = 60_000;
type Internals = { _speak: (text: string) => Promise<string>; _airVoice: unknown; onSpoken: unknown };
const q = queue as unknown as Internals;
const real = { fetch: globalThis.fetch, speak: q._speak, air: q._airVoice, spoken: q.onSpoken };

let reply: (dictated: string) => string;
let onWrite: () => void;
let prompts: string[];
let spoken: string[];
let aired: string[];
let renders = 0;

globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
  const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
  if (!url.startsWith('http://127.0.0.1:9/')) throw new Error('offline');
  const prompt = (JSON.parse(String(init?.body)).messages as { role: string; content: string }[])
    .filter(m => m.role === 'user').map(m => m.content).join('\n');
  prompts.push(prompt);
  onWrite();
  return chatCompletionResponse({
    id: 'fixture', usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
    message: { role: 'assistant', content: reply(prompt.match(/The time to announce is "([^"]+)"/)?.[1] ?? '') },
  });
}) as typeof fetch;

const speak = async (text: string) => {
  spoken.push(text);
  const file = join(root, `clip-${++renders}.wav`);
  writeFileSync(file, 'x');
  return file;
};
q._airVoice = async (_file: string, _wav: string, text: string) => {
  aired.push(text);
  return { voiceId: 'v', aired: Promise.resolve(null), clipMs: 1000 };
};
q.onSpoken = async () => true;

const track = (id: string, duration = 240) => ({ id, title: `Song ${id}`, artist: 'A', duration });
// On air since `startedAgoMs`, `duration` seconds long; nothing overlaps a seam.
const onAir = (duration: number, startedAgoMs = 0) => {
  queue.current = { track: track('now', duration), startedAt: new Date(Date.now() - startedAgoMs).toISOString(), crossSec: 0 } as never;
};
const check = () => withTalkAir('next-track', () => runHourlyCheck({ automatic: false }));
const waiting = () => queue._pendingVoice;
const boundary = () => queue.airPendingVoice(null);

mock.timers.enable({ apis: ['Date'], now: SIX });
beforeEach(() => {
  mock.timers.setTime(SIX);
  prompts = []; spoken = []; aired = [];
  reply = dictated => `It's ${dictated}, and here we are.`;
  onWrite = () => {};
  q._speak = speak;
  queue._pendingVoice = null;
  queue.upcoming = [];
  queue.current = null;
});

after(async () => {
  mock.timers.reset();
  globalThis.fetch = real.fetch;
  Object.assign(q, { _speak: real.speak, _airVoice: real.air, onSpoken: real.spoken });
  queue._pendingVoice = null;
  queue.upcoming = [];
  queue.current = null;
  await removeTempDir(root);
});

const AFTER = /(?:just after|a few minutes past|a little after) six in the evening/;

test('the check is written for the boundary it will air at, on the station clock', async () => {
  onAir(8 * 60);
  await check();
  assert.match(prompts[0], AFTER);
  assert.doesNotMatch(prompts[0], /top-of-the-hour/);
  mock.timers.setTime(SIX + 8 * MIN);
  await boundary();
  assert.equal(aired.length, 1);
  assert.match(aired[0], AFTER);
});

test('spoken at once, it says the time now', async () => {
  onAir(8 * 60);
  await withTalkAir('immediate', () => runHourlyCheck());
  assert.match(aired[0], /just (?:gone|past|turned) six in the evening/);
  assert.match(prompts[0], /top-of-the-hour/);
});

test('a reply with no time airs with the time', async () => {
  onAir(60);
  reply = () => 'Lovely to have your company.';
  await check();
  assert.match(waiting()!.clips[0].text, /^It's just (?:gone|past|turned) six in the evening\. Lovely to have your company\.$/);
});

test('a seam taken by a track with its own line is not the one forecast', async () => {
  onAir(2 * 60);
  queue.upcoming = [
    { track: track('a', 9 * 60), introScript: 'Here is Song a.', crossSec: 0 },
    { track: track('b') },
  ] as never;
  await check();
  assert.match(prompts[0], AFTER);
});

test('a model that outlasts the moment has its time corrected before it is voiced', async () => {
  onWrite = () => mock.timers.setTime(SIX + 9 * MIN);
  await withTalkAir('immediate', () => runHourlyCheck());
  assert.equal(spoken.length, 1);
  assert.match(spoken[0], /just after six in the evening/);
});

test('a boundary that moves away re-voices the waiting check, with no model', async () => {
  onAir(3 * 60);
  await check();
  await queue.retimePendingTimeCheck();
  assert.equal(spoken.length, 1, 'nothing moved, nothing rendered');
  // The 18:03 boundary was taken by other speech; the next is at 18:16.
  mock.timers.setTime(SIX + 3 * MIN);
  onAir(13 * 60);
  await queue.retimePendingTimeCheck();
  assert.equal(prompts.length, 1);
  assert.equal(spoken[1], "It's quarter past six in the evening, and here we are.");
  mock.timers.setTime(SIX + 16 * MIN);
  await boundary();
  assert.deepEqual(aired, [spoken[1]]);
});

test('a skip that brings the boundary forward holds the check, then re-times it', async () => {
  onAir(16 * 60);
  await check();
  mock.timers.setTime(SIX + 4 * MIN);
  await boundary();
  assert.deepEqual(aired, [], 'quarter past is not said at four minutes past');
  assert.ok(waiting());
  onAir(4 * 60);
  await queue.retimePendingTimeCheck();
  mock.timers.setTime(SIX + 8 * MIN);
  await boundary();
  assert.deepEqual(aired, ["It's just after six in the evening, and here we are."]);
});

test('a check that cannot be re-timed is dropped, never aired wrong', async () => {
  onAir(3 * 60);
  await check();
  waiting()!.clips[0].text = 'Es ist gerade sechs Uhr abends.';
  onAir(12 * 60);
  await queue.retimePendingTimeCheck();
  mock.timers.setTime(SIX + 12 * MIN);
  await boundary();
  assert.deepEqual(aired, []);
  assert.equal(waiting(), null);
});

test('a failed re-voice drops the check and is not tried every tick', async () => {
  onAir(3 * 60);
  await check();
  let tries = 0;
  q._speak = async () => { tries++; throw new Error('engine down'); };
  onAir(12 * 60);
  await queue.retimePendingTimeCheck();
  await queue.retimePendingTimeCheck();
  assert.equal(tries, 1);
  mock.timers.setTime(SIX + 12 * MIN);
  await boundary();
  assert.deepEqual(aired, []);
  assert.equal(waiting(), null);
});
