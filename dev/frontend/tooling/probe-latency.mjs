// One socket, no room or credentials. Use the same clock estimator as the web player.
import { setTimeout as sleep } from 'node:timers/promises';
import { io } from 'socket.io-client';
import { estimateClockSample, probeClock, selectClockOffset, sortedMedian } from '../lib/syncClock.ts';

const url = new URL(process.argv[2] || 'http://127.0.0.1:4000');
if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password ||
    url.pathname !== '/' || url.search || url.hash) {
  throw new Error('Supply the API origin only, without credentials, query or path.');
}
const socket = io(url.origin, {
  autoConnect: false, reconnection: false, timeout: 8000, transports: ['websocket'],
});
const samples = [];
const count = 16;
try {
  await new Promise((resolve, reject) => {
    socket.once('connect', resolve);
    socket.once('connect_error', reject);
    socket.connect();
  });
  for (let i = 0; i < count && socket.connected; i++) {
    const sample = estimateClockSample(await probeClock(socket, 2000));
    if (Number.isFinite(sample.rttMs) && sample.rttMs >= 0) samples.push(sample);
    if (i + 1 < count) await sleep(200);
  }
} finally {
  socket.close();
}
if (samples.length < 4) throw new Error('Too few matching clock replies for a useful estimate.');
const rtt = samples.map(s => s.rttMs).sort((a,b) => a-b);
const jitter = rtt[Math.floor(rtt.length * 0.75)] - rtt[Math.floor(rtt.length * 0.25)];
console.log(url.origin, samples.length + '/' + count + ' valid probes');
console.table({
  'Median round trip (ms)': sortedMedian(rtt).toFixed(1),
  'RTT interquartile range (ms)': jitter.toFixed(1),
  'Longest round trip (ms)': rtt.at(-1).toFixed(1),
  'Estimated server minus client clock (ms)': selectClockOffset(samples, 250, true).toFixed(1),
});
if (samples.length !== count) process.exitCode = 1;
