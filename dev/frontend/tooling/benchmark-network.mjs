// Run against a local development server and the fixture in docs/PERFORMANCE.md.
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { setTimeout as sleep } from 'node:timers/promises';
import { io } from 'socket.io-client';

const base = 'http://127.0.0.1:' + (process.env.PORT || '4000');
assert.match(base, /^http:\/\/127\.0\.0\.1:\d+$/);
const sockets = ['websocket', 'websocket', 'polling'].map(transport =>
  io(base, { transports: [transport], forceNew: true, reconnection: false, autoConnect: false }));

function report(label, samples) {
  samples.sort((a, b) => a - b);
  const percentile = ratio => samples[Math.ceil(samples.length * ratio) - 1].toFixed(2);
  console.log(label, { count: samples.length, p50ms: percentile(.5), p95ms: percentile(.95), maxMs: percentile(1) });
}

async function probe(socket, client) {
  const samples = [];
  for (let seq = 1; seq <= 100; seq++) {
    const reply = once(socket, 'sync:pong', { signal: AbortSignal.timeout(2000) });
    const t0 = Date.now();
    const start = performance.now();
    socket.emit('sync:ping', { t0, seq });
    const [pong] = await reply;
    samples.push(performance.now() - start);
    assert.equal(pong.seq, seq);
    assert.equal(pong.t0, t0);
    await sleep(10);
  }
  report(socket.io.engine.transport.name + ' client ' + client, samples);
}

const times = [];
async function search(worker) {
  for (let i = 0; i < 60; i++) {
    const path = worker === 0 ? '/spotify/search?q=BenchmarkSet' : '/search/songs?q=Artist%20' + (worker * 101 + i);
    const start = performance.now();
    const response = await fetch(base + path, { signal: AbortSignal.timeout(5000), redirect: 'error' });
    assert.equal(response.status, 200);
    const data = await response.json();
    times.push(performance.now() - start);
    assert.ok((data.results ?? data.playlists).length, 'Load the search fixture first');
    await sleep(12);
  }
}

try {
  await Promise.all(sockets.map(socket => {
    const connected = once(socket, 'connect', { signal: AbortSignal.timeout(5000) });
    socket.connect();
    return connected;
  }));
  await Promise.all([...sockets.map(probe), ...[0, 1, 2, 3].map(search)]);
  report('HTTP', times);
} finally {
  sockets.forEach(socket => socket.close());
}
