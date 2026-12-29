import assert from 'node:assert/strict';
import test from 'node:test';
import { loadTypeScript } from './loadTypeScript.mjs';

let analysis, live;
const { useBeatScheduler: renderScheduler } = loadTypeScript('hooks/useBeatScheduler.ts', {
  react: {
    useState: () => [analysis, value => { analysis = value; }],
    useRef: current => ({ current }),
    useEffect: effect => { const cleanup = effect(); if (cleanup) cleanups.push(cleanup); },
  },
  '../context/BeatContext': { useBeatEngine: () => ({}) },
  '../context/AudioContext': { useOptionalAudio: () => null },
  '../context/SyncContext': { useSyncInfo: () => ({ isRoomPlaying: true }) },
  './useRealtimeBeatDetector': { useRealtimeBeatDetector: enabled => { live = enabled; } },
  '../lib/api': { getAuthToken: () => null },
});
const cleanups = [];
const reset = () => { for (const cleanup of cleanups.splice(0)) cleanup(); };
const flush = () => new Promise(resolve => setImmediate(resolve));
const id = '0123456789abcdefghijKL';
test.afterEach(() => { reset(); analysis = null; });

test('YouTube, local tracks and unresolved placeholders use local beats without an analysis request', t => {
  const fetch = t.mock.method(globalThis, 'fetch', async () => Response.json({}));
  for (const track of [null, 'youtube:9g_abcdefgh?thumb=art', 'ws-p2p:yt:9g_abcdefgh_1234567890',
    '/files/song.wav', 'spotify-lazy:' + id, 'https://open.spotify.com/playlist/' + id]) {
    renderScheduler(track);
    assert.equal(live, true);
    reset();
  }
  assert.equal(fetch.mock.callCount(), 0);
});

test('a Spotify analysis applies only to its matching track, then local detection resumes', async t => {
  const fetch = t.mock.method(globalThis, 'fetch', async () => Response.json({ events: [{ timestamp: 0 }] }));
  renderScheduler('https://open.spotify.com/track/' + id + '?si=ignored');
  assert.equal(live, true);
  await flush();
  assert.equal(fetch.mock.calls[0].arguments[0], '/api/spotify/audio-analysis?spotifyId=' + id);
  reset();
  renderScheduler('spotify:track:' + id);
  assert.equal(live, false);
  renderScheduler('youtube:abcdefghijk');
  assert.equal(live, true);
  assert.equal(fetch.mock.callCount(), 1);
});

test('changing tracks cancels the request and ignores a late Spotify response', async t => {
  const fetch = t.mock.method(globalThis, 'fetch', async () => Response.json({ events: [{ timestamp: 100 }] }));
  renderScheduler('spotify:track:' + id);
  reset();
  assert.equal(fetch.mock.calls[0].arguments[1].signal.aborted, true);
  renderScheduler('youtube:abcdefghijk');
  await flush();
  assert.equal(analysis, null);
  assert.equal(live, true);
});
