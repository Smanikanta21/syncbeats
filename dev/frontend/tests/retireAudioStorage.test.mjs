import assert from 'node:assert/strict';
import test from 'node:test';
import { loadTypeScript } from './loadTypeScript.mjs';

const { clearLegacyAudioStorage } = loadTypeScript('lib/retireAudioStorage.ts');
const install = (key, value) => {
  const old = Object.getOwnPropertyDescriptor(globalThis, key);
  Object.defineProperty(globalThis, key, { configurable: true, value });
  return () => old ? Object.defineProperty(globalThis, key, old) : delete globalThis[key];
};

test('legacy cleanup deletes only the audio DB/cache entries and preserves account/assets', async () => {
  const deletedDbs = [], deletedCaches = [], deletedEntries = [];
  const restoreDb = install('indexedDB', { deleteDatabase(name) {
    deletedDbs.push(name);
    const request = {};
    queueMicrotask(() => request.onsuccess());
    return request;
  }, open() { throw new Error('Must never open the old audio database'); } });
  const restoreCaches = install('caches', {
    keys: async () => ['static-audio-assets', 'apis', 'images'],
    delete: async name => { deletedCaches.push(name); },
    open: async name => ({
      keys: async () => name === 'apis'
        ? [{ url: 'https://syncbeats.invalid/api/rooms/123456/yt-proxy' }, { url: 'https://syncbeats.invalid/api/auth/me' }]
        : [{ url: 'https://syncbeats.invalid/logo.png' }],
      match: async () => new Response('{}', { headers: { 'Content-Type': 'application/json' } }),
      delete: async request => { deletedEntries.push(request.url); },
    }),
  });
  try {
    await clearLegacyAudioStorage();
    assert.deepEqual(deletedDbs, ['SyncBeatsDB']);
    assert.deepEqual(deletedCaches, ['static-audio-assets']);
    assert.deepEqual(deletedEntries, ['https://syncbeats.invalid/api/rooms/123456/yt-proxy']);
  } finally { restoreDb(); restoreCaches(); }
});

test('an old tab blocking audio DB deletion never blocks playback startup', async () => {
  const restoreDb = install('indexedDB', { deleteDatabase() {
    const request = {};
    queueMicrotask(() => request.onblocked());
    return request;
  } });
  const restoreCaches = install('caches', undefined);
  try { await clearLegacyAudioStorage(); } finally { restoreDb(); restoreCaches(); }
});
