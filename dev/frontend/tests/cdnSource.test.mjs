import assert from 'node:assert/strict';
import test from 'node:test';
import { loadTypeScript } from './loadTypeScript.mjs';

const { fetchCdnSource } = loadTypeScript('lib/cdnSource.ts');

test('stream resolution fetches metadata once and does not request audio bytes', async () => {
  const calls = [];
  const source = await fetchCdnSource('https://api.invalid/resolve?format=json', {
    headers: { Authorization: 'Bearer fixture-token' },
    fetcher: async (url, init) => {
      calls.push({ url, init });
      return Response.json({ url: 'https://cdn.invalid/song', provider: 'rapidapi' });
    },
  });
  assert.equal(source.url, 'https://cdn.invalid/song');
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, 'https://api.invalid/resolve?format=json');
  assert.equal(calls[0].init.cache, 'no-store');
  assert.equal(calls[0].init.redirect, 'error');
  assert.equal(calls[0].init.headers.Authorization, 'Bearer fixture-token');
});

test('an unavailable or non-HTTPS source never becomes a media URL', async () => {
  await assert.rejects(fetchCdnSource('/resolve', { fetcher: async () => new Response(null, { status: 502 }) }), /502/);
  await assert.rejects(fetchCdnSource('/resolve', { fetcher: async () => Response.json({ url: 'http://cdn.invalid/song', provider: 'rapidapi' }) }), /valid CDN URL/);
  await assert.rejects(fetchCdnSource('/resolve', { fetcher: async () => Response.json({ url: 'https://cdn.invalid/song' }) }), /valid CDN URL/);
});

test('a cancelled metadata response cannot start a stream', async () => {
  const controller = new AbortController();
  await assert.rejects(fetchCdnSource('/resolve', { signal: controller.signal, fetcher: async () => {
    controller.abort();
    return Response.json({ url: 'https://cdn.invalid/song', provider: 'rapidapi' });
  } }), { name: 'AbortError' });
});
