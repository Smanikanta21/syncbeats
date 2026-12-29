import assert from 'node:assert/strict';
import test from 'node:test';
import { loadTypeScript } from './loadTypeScript.mjs';

const { bypassAudioCache } = loadTypeScript('lib/mediaCachePolicy.ts');
const matches = (href, destination = '') => bypassAudioCache({ request: { destination }, url: new URL(href) });

test('online audio bypasses persistent PWA caching even without a filename extension', () => {
  assert.equal(matches('https://cdn.invalid/videoplayback?signature=example', 'audio'), true);
  assert.equal(matches('https://cdn.invalid/song.mp3', 'audio'), true);
  assert.equal(bypassAudioCache({ request: { destination: '', cache: 'no-store' },
    url: new URL('https://cdn.invalid/videoplayback') }), true,
    'RAM-buffer downloads opt out of service-worker storage too');
});

test('fresh song URL metadata bypasses the API and cross-origin cache defaults', () => {
  assert.equal(matches('https://syncbeats.invalid/api/rooms/123456/yt-resolve?format=json'), true);
  assert.equal(matches('https://api.invalid/rooms/123456/yt-proxy?videoId=abcdefghijk'), true);
  assert.equal(matches('https://syncbeats.invalid/api/search/youtube/download?format=json'), true);
});

test('app shell, images and other assets retain their existing caching rules', () => {
  assert.equal(matches('https://syncbeats.invalid/hub', 'document'), false);
  assert.equal(matches('https://cdn.invalid/cover.webp', 'image'), false);
  assert.equal(matches('https://syncbeats.invalid/api/auth/me'), false);
  const restored = (0, eval)('(' + bypassAudioCache.toString() + ')');
  assert.equal(restored({ request: { destination: 'audio' }, url: new URL('https://cdn.invalid/audio') }), true,
    'the Workbox callback has no module closure dependencies');
});

test('private preview pages and router requests always use the network', () => {
  assert.equal(matches('https://syncbeats.invalid/test', 'document'), true);
  assert.equal(matches('https://syncbeats.invalid/test/room/012345?_rsc=abc'), true);
  assert.equal(matches('https://syncbeats.invalid/testing'), false);
});
