// Read-only HTTP probe. Use with the disposable fixture in docs/PERFORMANCE.md.
import { createHash } from 'node:crypto';
import assert from 'node:assert/strict';

const base = 'http://127.0.0.1:' + (process.env.PORT || '4000');
assert.match(base, /^http:\/\/127\.0\.0\.1:\d+$/);
const cases = [
  ['unique song', 'search/songs', i => createHash('md5').update(String(97000 + i)).digest('hex').slice(0, 12), 1],
  ['repeated artist', 'search/songs', () => 'Artist 3399', 10],
  ['playlist counts', 'spotify/search', () => 'BenchmarkSet', 8],
];

for (const [name, path, query, expected] of cases) {
  const times = [];
  const cache = {};
  for (let i = -3; i < 40; i++) {
    const url = base + '/' + path + '?q=' + encodeURIComponent(query(i));
    const start = performance.now();
    const response = await fetch(url, { signal: AbortSignal.timeout(5000), redirect: 'error' });
    assert.equal(response.status, 200);
    const data = await response.json();
    const elapsed = performance.now() - start;
    assert.equal((data.results ?? data.playlists).length, expected, 'Load the benchmark fixture first');
    if (data.playlists) assert.ok(data.playlists.every(row => row.trackCount === 1000));
    if (i < 0) continue;
    times.push(elapsed);
    const status = response.headers.get('server-timing')?.match(/desc="(\w+)"/)?.[1];
    if (status) cache[status] = (cache[status] || 0) + 1;
  }
  times.sort((a, b) => a - b);
  const percentile = ratio => times[Math.ceil(times.length * ratio) - 1].toFixed(2);
  console.log(name, { p50ms: percentile(.5), p95ms: percentile(.95), maxMs: percentile(1), cache });
}
