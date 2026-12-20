import assert from 'assert';
import { createServer } from 'http';
import express from 'express';
import { audioSourceHandler, resolveFreshAudio, AudioSource } from './audioResolve';

export async function testAudioRecovery(): Promise<void> {
  const server = createServer((req, res) => {
    res.setHeader('Content-Type', 'application/json');
    if (req.url === '/direct') { res.statusCode = 503; res.end('{}'); }
    else { res.end(JSON.stringify({ url: 'https://fixture.invalid/fresh.m4a' })); }
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  assert.ok(address && typeof address !== 'string');
  const base = `http://127.0.0.1:${address.port}`;
  let calls = 0;
  try {
    const request = async (route: string) => {
      calls++;
      const res = await fetch(base + route, { signal: AbortSignal.timeout(1000) });
      if (!res.ok) throw new Error('Fixture unavailable');
      return (await res.json() as { url: string }).url;
    };
    assert.deepEqual(await resolveFreshAudio(() => request('/direct'), () => request('/rapid')), { url: 'https://fixture.invalid/fresh.m4a', provider: 'rapidapi' });
    assert.equal(calls, 2);
    calls = 0;
    assert.deepEqual(await resolveFreshAudio(() => request('/rapid'), () => request('/direct')), { url: 'https://fixture.invalid/fresh.m4a', provider: 'yt-dlp' });
    assert.equal(calls, 1, 'healthy direct resolution does not spend fallback quota');
    assert.equal(await resolveFreshAudio(async () => 'file:///bad', async () => null), null);
    assert.equal(await resolveFreshAudio(async () => null, async () => { throw new Error('both unavailable'); }), null);
  } finally { await new Promise<void>(resolve => server.close(() => resolve())); }

  let source: AudioSource | null = { url: 'https://cdn.invalid/song.m4a', provider: 'yt-dlp' };
  let shouldThrow = false;
  let resolutions = 0;
  let forcedRapid = false;
  const app = express();
  app.get(['/rooms/:roomId/yt-resolve', '/rooms/:roomId/yt-proxy', '/search/youtube/download'],
    audioSourceHandler(async (id, rapidOnly) => {
      assert.equal(id, 'abcdefghijk');
      resolutions++;
      forcedRapid = rapidOnly;
      if (shouldThrow) throw new Error('Upstream unavailable');
      return source;
    }));
  const api = createServer(app);
  await new Promise<void>(resolve => api.listen(0, '127.0.0.1', resolve));
  const apiAddress = api.address();
  assert.ok(apiAddress && typeof apiAddress !== 'string');
  const apiBase = `http://127.0.0.1:${apiAddress.port}`;
  try {
    const response = await fetch(apiBase + '/rooms/123456/yt-resolve?videoId=abcdefghijk&format=json');
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('cache-control'), 'no-store');
    assert.match(response.headers.get('content-type') || '', /application\/json/);
    assert.deepEqual(await response.json(), source);
    for (const route of ['/rooms/123456/yt-resolve', '/rooms/123456/yt-proxy', '/search/youtube/download']) {
      const redirect = await fetch(apiBase + route + '?videoId=abcdefghijk', { redirect: 'manual' });
      assert.equal(redirect.status, 302);
      assert.equal(redirect.headers.get('location'), source!.url);
      assert.equal(redirect.headers.get('cache-control'), 'no-store');
    }
    await fetch(apiBase + '/rooms/123456/yt-resolve?videoId=youtube:abcdefghijk&format=json&provider=rapidapi');
    assert.equal(forcedRapid, true);
    const previous = resolutions;
    const invalid = await fetch(apiBase + '/rooms/123456/yt-resolve?videoId=bad&format=json');
    assert.equal(invalid.status, 400);
    assert.equal(resolutions, previous, 'invalid input never calls the provider');
    source = null;
    assert.equal((await fetch(apiBase + '/rooms/123456/yt-resolve?videoId=abcdefghijk')).status, 502);
    source = { url: 'http://unsafe.invalid/audio', provider: 'yt-dlp' };
    assert.equal((await fetch(apiBase + '/rooms/123456/yt-resolve?videoId=abcdefghijk')).status, 502);
    shouldThrow = true;
    assert.equal((await fetch(apiBase + '/rooms/123456/yt-resolve?videoId=abcdefghijk')).status, 502);
  } finally {
    api.closeAllConnections();
    await new Promise<void>(resolve => api.close(() => resolve()));
  }
  console.log('Audio recovery: provider fallback and direct CDN JSON/redirect contract passed');
}
