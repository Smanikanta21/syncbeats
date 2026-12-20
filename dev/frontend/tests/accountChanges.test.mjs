import test from 'node:test';
import assert from 'node:assert/strict';
import { loadTypeScript } from './loadTypeScript.mjs';

const { parseAccountChange, publishAccountChange, subscribeAccountChanges, createAccountRevalidator } = loadTypeScript('lib/accountChanges.ts');
const { mergeAccountSettings } = loadTypeScript('lib/settingsMerge.ts');
const { playlistSummaryForView, playlistTracksForView } = loadTypeScript('lib/playlistData.ts');
const flush = () => new Promise(resolve => setTimeout(resolve, 15));

test('change listeners only receive notifications for their own account', () => {
  const received = [];
  const unsubscribe = subscribeAccountChanges('account-a', change => received.push(change));
  publishAccountChange('account-b', { resources: ['playlists'] });
  assert.equal(received.length, 0);
  publishAccountChange('account-a', { resources: ['playlists'], playlistId: 'renamed' });
  assert.equal(received[0].playlistId, 'renamed');
  unsubscribe();
  publishAccountChange('account-a', { resources: ['playlists'] });
  assert.equal(received.length, 1);
});

test('invalid change payloads cannot trigger account refreshes', () => {
  for (const value of [null, {}, { resources: ['unknown'] }, { resources: [] }, { resources: 'playlists' }]) {
    assert.equal(parseAccountChange(value), null);
  }
  assert.deepEqual(parseAccountChange({ resources: ['playlists'], playlistId: 'id', action: 'deleted' }), {
    resources: ['playlists'], playlistId: 'id', action: 'deleted', timestamp: undefined,
  });
});

test('bursts of account edits cause one background fetch', async () => {
  let calls = 0;
  const refresh = createAccountRevalidator(() => { calls++; }, () => true, 0);
  refresh.trigger(); refresh.trigger(); refresh.trigger();
  await flush();
  assert.equal(calls, 1);
  refresh.dispose();
});

test('an edit during an in-flight fetch forces another fetch without overlapping', async () => {
  let calls = 0;
  let finish;
  const refresh = createAccountRevalidator(() => {
    calls++;
    if (calls === 1) return new Promise(resolve => { finish = resolve; });
  }, () => true, 0);
  refresh.trigger();
  await flush();
  refresh.trigger({ resources: ['playlists'] });
  assert.equal(calls, 1);
  finish();
  await flush();
  assert.equal(calls, 2);
  refresh.dispose();
});

test('hidden views defer requests and disposed views do not fetch', async () => {
  let visible = false;
  let calls = 0;
  const refresh = createAccountRevalidator(() => { calls++; }, () => visible, 0);
  refresh.trigger();
  await flush();
  assert.equal(calls, 0);
  visible = true;
  refresh.trigger();
  await flush();
  assert.equal(calls, 1);
  refresh.trigger();
  refresh.dispose();
  await flush();
  assert.equal(calls, 1);
});

test('fetch failures preserve the ability to recover on the next refresh', async () => {
  let calls = 0;
  const refresh = createAccountRevalidator(() => { calls++; throw new Error('Offline'); }, () => true, 0);
  refresh.trigger(); await flush();
  refresh.trigger(); await flush();
  assert.equal(calls, 2);
  refresh.dispose();
});

test('playlist library summaries do not fabricate or preload tracks', () => {
  const summary = playlistSummaryForView({ id: 'playlist', name: 'Renamed on Mac', sourceType: 'APPLE_MUSIC', trackCount: 499 });
  assert.equal(summary.name, 'Renamed on Mac');
  assert.equal(summary.itemCount, 499);
  assert.equal(summary.source, 'SYNCBEATS');
  assert.equal(Object.hasOwn(summary, 'tracks'), false);
});

test('lazy playlist tracks preserve catalog and playlist IDs independently', () => {
  const [track] = playlistTracksForView([{ id: 'playlist-track', resolvedYoutubeId: 'video',
    song: { id: 'catalog-song', title: 'Song', albumArt: 'cover' } }]);
  assert.equal(track.id, 'video');
  assert.equal(track.playlistTrackId, 'playlist-track');
  assert.equal(track.dbSongId, 'catalog-song');
  assert.equal(track.url, 'youtube:video');
});

test('current cloud settings override stale local snapshots without dropping defaults', () => {
  const merged = mergeAccountSettings({ volume: 0.5, reducedMotion: false, islandCustomizer: { delay: 3, art: true } },
    { volume: 0.1, islandCustomizer: { delay: 10 } },
    { volume: 0.8, islandCustomizer: { delay: 6 } });
  assert.equal(merged.volume, 0.8);
  assert.equal(merged.reducedMotion, false);
  assert.deepEqual(merged.islandCustomizer, { delay: 6, art: true });
});

test('account feed subscribes again after reconnect and ignores late acknowledgements after cleanup', () => {
  let cleanup;
  const events = new Map();
  const acknowledgements = [];
  const emitted = [];
  const socket = {
    connected: false,
    on: (event, callback) => events.set(event, callback),
    off: (event, callback) => { if (events.get(event) === callback) events.delete(event); },
    emit: (event, payload, acknowledge) => { emitted.push({ event, payload }); if (acknowledge) acknowledgements.push(acknowledge); },
    connect() { this.connected = true; events.get('connect')?.(); },
  };
  const { useAccountSync } = loadTypeScript('hooks/useAccountSync.ts', {
    react: { useEffect: effect => { cleanup = effect(); } },
    '../lib/socket': { getSocket: () => socket },
  });
  const received = [];
  const unsubscribe = subscribeAccountChanges('feed-owner', change => received.push(change));
  useAccountSync('fixture-token', 'feed-owner');
  assert.equal(emitted[0].event, 'account:subscribe');
  assert.deepEqual(emitted[0].payload, { token: 'fixture-token' });
  acknowledgements[0]({ ok: true });
  assert.equal(received.length, 1);
  events.get('account:changed')({ resources: ['playlists'] });
  assert.equal(received.length, 2);
  events.get('connect')();
  assert.equal(acknowledgements.length, 2);
  cleanup();
  acknowledgements[1]({ ok: true });
  assert.equal(received.length, 2);
  assert.equal(emitted.at(-1).event, 'account:unsubscribe');
  assert.equal(events.has('account:changed'), false);
  unsubscribe();
});

test('closed panels fetch nothing and visible panels revalidate after being hidden', async () => {
  const originalWindow = globalThis.window;
  const originalDocument = globalThis.document;
  const cleanups = [];
  const doc = new EventTarget();
  doc.hidden = false;
  globalThis.document = doc;
  globalThis.window = new EventTarget();
  const { useAccountRevalidation } = loadTypeScript('hooks/useAccountRevalidation.ts', {
    react: {
      useRef: current => ({ current }),
      useLayoutEffect: effect => effect(),
      useEffect: effect => cleanups.push(effect()),
    },
  });
  let calls = 0;
  try {
    useAccountRevalidation('panel-owner', ['playlists'], () => { calls++; }, { enabled: false });
    publishAccountChange('panel-owner', { resources: ['playlists'] });
    await new Promise(resolve => setTimeout(resolve, 80));
    assert.equal(calls, 0);
    useAccountRevalidation('panel-owner', ['playlists'], () => { calls++; });
    await new Promise(resolve => setTimeout(resolve, 80));
    assert.equal(calls, 1);
    doc.hidden = true;
    publishAccountChange('panel-owner', { resources: ['playlists'] });
    await new Promise(resolve => setTimeout(resolve, 80));
    assert.equal(calls, 1);
    doc.hidden = false;
    doc.dispatchEvent(new Event('visibilitychange'));
    await new Promise(resolve => setTimeout(resolve, 80));
    assert.equal(calls, 2);
  } finally {
    for (const cleanup of cleanups) cleanup?.();
    if (originalWindow === undefined) delete globalThis.window; else globalThis.window = originalWindow;
    if (originalDocument === undefined) delete globalThis.document; else globalThis.document = originalDocument;
  }
});
