import assert from 'node:assert/strict';
import { test } from 'node:test';
import { loadTypeScript } from './loadTypeScript.mjs';
const { scheduleArrival } = loadTypeScript('lib/playbackTiming.ts');

test('schedule diagnostics use the actual start with pause offset and server clock adjustment', () => {
  assert.deepEqual(scheduleArrival({ startEpoch: 10000, pauseOffset: 5 }, 200, 14000), { leadMs: 800, lateByMs: 0 });
  assert.deepEqual(scheduleArrival({ startEpoch: 10000, pauseOffset: 5 }, 200, 15000), { leadMs: -200, lateByMs: 200 });
});

test('deferred audio keeps the shared start and catches up once for late decode and output latency', () => {
  const { renderSchedule } = loadTypeScript('lib/playbackTiming.ts');
  const event = { startEpoch: 5000, atEpoch: 10000, fromPosition: 5 };
  assert.equal(scheduleArrival(event, 100, 9500).leadMs, 400);
  assert.deepEqual(renderSchedule(event, 9500, 1, 0.02, 20), { start: 1.48, position: 5 });
  assert.deepEqual(renderSchedule(event, 10200, 1, 0.02, 20), { start: 1, position: 5.22 });
  assert.deepEqual(renderSchedule(event, 30000, 1, 0, 20), { start: 1, position: 20 });
});
