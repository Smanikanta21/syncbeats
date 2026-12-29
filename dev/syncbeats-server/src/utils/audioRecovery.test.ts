import assert from 'assert';
import { createServer } from 'http';
import express from 'express';
import { type AudioSource, catalogAudio, rapidLookup, ResolverBusy, ResolverTimeout } from '../services/catalogAudio';
import { audioSourceHandler } from './audioResolve';

export async function testAudioRecovery(): Promise<void> {
  await testCatalogAudio();
  let source: AudioSource | null = { url: 'https://cdn.invalid/song.m4a', provider: 'rapidapi' };
  let shouldThrow = false;
  let resolutions = 0;
  let refreshed = false;
  const app = express();
  app.get(['/rooms/:roomId/yt-resolve', '/rooms/:roomId/yt-proxy', '/search/youtube/download'],
    audioSourceHandler(async (id, refresh) => {
      assert.equal(id, 'abcdefghijk');
      resolutions++;
      refreshed = refresh;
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
    await fetch(apiBase + '/rooms/123456/yt-resolve?videoId=youtube:abcdefghijk&format=json&refresh=1');
    assert.equal(refreshed, true);
    const previous = resolutions;
    const invalid = await fetch(apiBase + '/rooms/123456/yt-resolve?videoId=bad&format=json');
    assert.equal(invalid.status, 400);
    assert.equal(resolutions, previous, 'invalid input never calls the provider');
    source = null;
    assert.equal((await fetch(apiBase + '/rooms/123456/yt-resolve?videoId=abcdefghijk')).status, 502);
    source = { url: 'http://unsafe.invalid/audio', provider: 'rapidapi' };
    assert.equal((await fetch(apiBase + '/rooms/123456/yt-resolve?videoId=abcdefghijk')).status, 502);
    shouldThrow = true;
    assert.equal((await fetch(apiBase + '/rooms/123456/yt-resolve?videoId=abcdefghijk')).status, 502);
  } finally {
    api.closeAllConnections();
    await new Promise<void>(resolve => api.close(() => resolve()));
  }
  console.log('Audio recovery: shared provider and direct CDN JSON/redirect contract passed');
}

async function testCatalogAudio() {
  const id = 'abcdefghijk';
  const link = 'https://cdn.invalid/song.mp3';
  const client = new AbortController();
  const signal = client.signal;
  let now = Date.now();
  let calls = 0;
  const resolve = catalogAudio(async () => { calls++; return link; }, { now: () => now });
  const results = await Promise.all([1, 2, 3].map(() => resolve(id, false, signal)));
  assert.equal(calls, 1);
  assert.ok(results.every(item => item?.url === link));
  await resolve(id, false, signal);
  await resolve(id, true, signal);
  assert.equal(calls, 1);
  now += 3500;
  await resolve(id, true, signal);
  assert.equal(calls, 2);
  now += 31_000;
  await resolve(id, false, signal);
  assert.equal(calls, 3);

  const stale = catalogAudio(async () => link + '?expire=1000000000', { now: () => now });
  assert.equal(await stale(id, false, signal), null);
  const bounded = catalogAudio(async () => { calls++; return link; }, { capacity: 1 });
  for (const video of [id, 'lmnopqrstuv', id]) await bounded(video, false, signal);
  assert.equal(calls, 6, 'only one link fits in this cache');

  let failed = 0;
  const bad = catalogAudio(async () => { failed++; return 'http://bad.test/'; }, { now: () => now });
  assert.equal(await bad(id, false, signal), null);
  assert.equal(await bad(id, true, signal), null);
  assert.equal(failed, 1);
  now += 16_000;
  await bad(id, false, signal);
  assert.equal(failed, 2);

  let providerSignal!: AbortSignal;
  const slow = catalogAudio((_, upstream) => {
    providerSignal = upstream;
    return new Promise(() => {});
  }, { deadlineMs: 40, limit: 1 });
  const second = new AbortController();
  const pending = Promise.allSettled([slow(id, false, signal), slow(id, false, second.signal)]);
  await assert.rejects(slow('lmnopqrstuv', false, signal), ResolverBusy);
  client.abort();
  assert.equal(providerSignal.aborted, false);
  second.abort();
  assert.equal(providerSignal.aborted, true);
  assert.ok((await pending).every(item => item.status === 'rejected'));
  await assert.rejects(slow(id, false, new AbortController().signal), ResolverTimeout);
  assert.ok(providerSignal.aborted);

  let attempts = 0;
  const lookup = rapidLookup(['fixture'], async () => {
    attempts++;
    return new Response(null, { status: 429 });
  }, () => now);
  const fresh = new AbortController().signal;
  await assert.rejects(lookup(id, fresh), ResolverBusy);
  await assert.rejects(lookup(id, fresh), ResolverBusy);
  assert.equal(attempts, 1);
  now += 61_000;
  await assert.rejects(lookup(id, fresh), ResolverBusy);
  assert.equal(attempts, 2);
}
