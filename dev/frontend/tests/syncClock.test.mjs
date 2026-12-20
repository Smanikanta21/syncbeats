import assert from 'node:assert/strict';
import test from 'node:test';
import { loadTypeScript } from './loadTypeScript.mjs';

const { estimateClockSample, selectClockOffset } = loadTypeScript('lib/syncClock.ts');

test('four-timestamp estimate removes server processing time and returns server-minus-client offset', () => {
  const sample = estimateClockSample({ t0: 1_000, t1: 1_125, t2: 1_130, t3: 1_255 });
  assert.equal(sample.rttMs, 250);
  assert.equal(sample.offsetMs, 0);
});

test('asymmetric paths leave a measurable offset error instead of hiding it as network RTT', () => {
  // 160 ms client-to-server and 80 ms server-to-client. With equal clocks,
  // the midpoint estimator is biased by half the path asymmetry (40 ms).
  const sample = estimateClockSample({ t0: 0, t1: 160, t2: 160, t3: 240 });
  assert.equal(sample.rttMs, 240);
  assert.equal(sample.offsetMs, 40);
});

test('a 278ms WAN bootstraps in the first burst even though the default gate is 250ms', () => {
  const samples = [278, 279, 280, 281, 282, 283, 850].map((rttMs, i) => ({ rttMs, offsetMs: i === 6 ? 400 : 42 }));
  assert.equal(selectClockOffset(samples, 250, true), 42);
  // After bootstrap, a wholly rejected burst cannot move the existing clock.
  assert.equal(selectClockOffset(samples, 250), null);
});

test('gated samples take priority and timed-out or invalid replies cannot establish sync', () => {
  assert.equal(selectClockOffset([{ rttMs: 30, offsetMs: 7 }, { rttMs: 290, offsetMs: 80 }], 250, true), 7);
  assert.equal(selectClockOffset([
    { rttMs: NaN, offsetMs: NaN }, { rttMs: -1, offsetMs: 0 }, { rttMs: 50, offsetMs: Infinity },
  ], 250, true), null);
  assert.equal(selectClockOffset([], 250, true), null);
});

test('even low-delay subsets use a midpoint, not a positive offset bias', () => {
  const valid = [-4, 2, 10, 12].map((offsetMs, i) => ({ offsetMs, rttMs: i + 1 }));
  assert.equal(selectClockOffset(valid, 250), -1);
});

test('concurrent UI and playback probes match their own replies and release listeners', async () => {
  const { EventEmitter } = await import('node:events');
  const { probeClock } = loadTypeScript('lib/syncClock.ts');
  const socket = Object.assign(new EventEmitter(), { connected: true });
  const sent = [];
  socket.on('sync:ping', ping => sent.push(ping));
  const playback = probeClock(socket, 500);
  const graph = probeClock(socket, 500);
  assert.notEqual(sent[0].seq, sent[1].seq);
  socket.emit('sync:pong', { ...sent[0], t0: -1, t1: 3, t2: 3 });
  socket.emit('sync:pong', { ...sent[1], t1: 12, t2: 12 });
  assert.equal((await graph).t1, 12);
  assert.equal(socket.listenerCount('sync:pong'), 1);
  socket.emit('sync:pong', { ...sent[0], t1: 15, t2: 15 });
  assert.equal((await playback).t1, 15);
  const pending = probeClock(socket, 500);
  socket.emit('disconnect');
  assert.ok(Number.isNaN((await pending).t1));
  assert.equal(socket.listenerCount('sync:pong'), 0);
  assert.equal(socket.listenerCount('disconnect'), 0);
});

test('adaptive sample counts converge in both directions and the room gets full median RTT', () => {
  const { useAdaptiveSync } = loadTypeScript('hooks/useAdaptiveSync.ts', {
    react: { useRef: current => ({ current }), useState: value => [value, () => {}], useCallback: fn => fn },
  });
  const reports = [];
  const socket = { connected: true, volatile: { emit: (_, data) => reports.push(data) } };
  const { paramsRef, reportBurst } = useAdaptiveSync(socket);
  for (let i = 0; i < 8; i++) reportBurst([300, 310, 350, 390], '123456');
  assert.equal(paramsRef.current.NTP_SAMPLE_COUNT, 4);
  assert.deepEqual(reports.at(-1), { roomId: '123456', latency: 330, jitter: 80 });
  socket.connected = false;
  for (let i = 0; i < 8; i++) reportBurst([10, 11, 12, 13], '123456');
  assert.equal(paramsRef.current.NTP_SAMPLE_COUNT, 7);
  assert.equal(reports.length, 8);
});
