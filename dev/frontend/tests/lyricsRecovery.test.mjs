import assert from 'node:assert/strict';
import { setImmediate } from 'node:timers/promises';
import test from 'node:test';
import { loadTypeScript } from './loadTypeScript.mjs';

// Exercise the real component's effects without a browser or a live provider.
// State and refs persist across renders, and changed effects run their cleanup.
let active;
const react = {
  memo: component => component,
  useMemo: compute => compute(),
  useState(initial) {
    const h = active, i = h.cursor++;
    h.slots[i] ??= { value: typeof initial === 'function' ? initial() : initial };
    return [h.slots[i].value, value => {
      h.slots[i].value = typeof value === 'function' ? value(h.slots[i].value) : value;
    }];
  },
  useRef(initial) {
    const h = active, i = h.cursor++;
    h.slots[i] ??= { current: initial };
    return h.slots[i];
  },
  useCallback(callback) { active.cursor++; return callback; },
  useEffect(callback, deps) {
    const h = active, i = h.cursor++, previous = h.slots[i];
    if (!previous || !deps || deps.some((value, j) => !Object.is(value, previous.deps[j]))) {
      h.pending.push(() => {
        previous?.cleanup?.();
        h.slots[i] = { deps, callback, cleanup: callback() };
      });
    }
  },
};
const { SyncedLyrics } = loadTypeScript('components/room/SyncedLyrics.tsx', {
  react,
  'framer-motion': { motion: { div: 'div' } },
  'lucide-react': { Music2: 'svg', Loader2: 'svg' },
  '../../lib/utils': { cn: (...classes) => classes.filter(Boolean).join(' ') },
});

function fixture(t) {
  const requests = [];
  const oldFetch = globalThis.fetch;
  const oldRaf = globalThis.requestAnimationFrame;
  const oldCancelRaf = globalThis.cancelAnimationFrame;
  globalThis.requestAnimationFrame = () => 1;
  globalThis.cancelAnimationFrame = () => {};
  globalThis.fetch = (url, options) => new Promise(resolve => {
    // Deliberately allow a response after cancellation to test the stale guard.
    requests.push({ url, signal: options.signal, respond: (data, ok = true) => resolve({ ok, json: async () => data }) });
  });
  const h = {
    slots: [], cursor: 0, pending: [],
    render(props) {
      active = h;
      h.cursor = 0;
      const tree = SyncedLyrics(props);
      for (const effect of h.pending.splice(0)) effect();
      return tree;
    },
    dispose() { for (const slot of h.slots) slot?.cleanup?.(); },
    get lines() { return h.slots[0].value; },
    get status() { return h.slots[1].value; },
  };
  t.after(() => {
    h.dispose();
    globalThis.fetch = oldFetch;
    globalThis.requestAnimationFrame = oldRaf;
    globalThis.cancelAnimationFrame = oldCancelRaf;
  });
  return { h, requests };
}
const lyric = (text, duration = 200) => ({ duration, syncedLyrics: `[00:00.00] ${text}` });
const saved = { title: 'Coldplay - Yellow', artist: '', duration: 0 };

test('a restored paused track fetches lyrics before audio supplies its duration', async t => {
  const { h, requests } = fixture(t);
  h.render(saved);
  assert.equal(requests.length, 1);
  assert.equal(new URL(requests[0].url, 'https://syncbeats.test').searchParams.get('q'), 'Coldplay Yellow');
  requests[0].respond([lyric('Look at the stars')]);
  await setImmediate();
  assert.equal(h.status, 'idle');
  assert.equal(h.lines[0].text, 'Look at the stars');
});

test('decoded duration refines the lyrics version and rejects the earlier response', async t => {
  const { h, requests } = fixture(t);
  h.render(saved);
  h.render({ ...saved, duration: 270 });
  assert.equal(requests.length, 2);
  assert.equal(requests[0].signal.aborted, true);
  requests[1].respond([lyric('Wrong live version', 310), lyric('Matching studio version', 270)]);
  await setImmediate();
  requests[0].respond([lyric('Earlier unmatched version')]);
  await setImmediate();
  assert.equal(h.lines[0].text, 'Matching studio version');
});

test('switching tracks prevents a delayed previous lyric from overwriting the new track', async t => {
  const { h, requests } = fixture(t);
  h.render(saved);
  h.render({ title: 'New track', artist: 'New artist', duration: 0 });
  requests[1].respond([lyric('New lyrics')]);
  await setImmediate();
  requests[0].respond([lyric('Old lyrics')]);
  await setImmediate();
  assert.equal(requests[0].signal.aborted, true);
  assert.equal(h.lines[0].text, 'New lyrics');
});

test('clearing the room cancels retrieval and clears lyrics from the saved track', async t => {
  const { h, requests } = fixture(t);
  h.render(saved);
  h.render({ title: null, duration: 0 });
  requests[0].respond([lyric('Old lyrics')]);
  await setImmediate();
  assert.equal(requests[0].signal.aborted, true);
  assert.deepEqual(h.lines, []);
  assert.equal(h.status, 'idle');
});

test('rejoining the same saved song retries a previously unsuccessful lookup', async t => {
  const { h, requests } = fixture(t);
  const prepared = { ...saved, duration: 200 };
  h.render(prepared);
  requests[0].respond([]);
  await setImmediate();
  assert.equal(h.status, 'no-lyrics');
  h.render({ title: null, duration: 0 });
  h.render(prepared);
  assert.equal(requests.length, 2);
  requests[1].respond([lyric('Lyrics after recovery')]);
  await setImmediate();
  assert.equal(h.status, 'idle');
  assert.equal(h.lines[0].text, 'Lyrics after recovery');
});

test('Strict Mode effect replay starts a usable replacement request', async t => {
  const { h, requests } = fixture(t);
  h.render(saved);
  const effects = h.slots.filter(slot => slot?.callback);
  for (const effect of effects) effect.cleanup?.();
  for (const effect of effects) effect.cleanup = effect.callback();
  assert.equal(requests.length, 2);
  assert.equal(requests[0].signal.aborted, true);
  requests[1].respond([lyric('Recovered lyrics')]);
  requests[0].respond([lyric('Cancelled lyrics')]);
  await setImmediate();
  assert.equal(h.lines[0].text, 'Recovered lyrics');
});

test('provider failure is an error, not an instrumental track, and can be retried', async t => {
  const { h, requests } = fixture(t);
  h.render(saved);
  requests[0].respond({ error: 'Provider unavailable' }, false);
  await setImmediate();
  assert.equal(h.status, 'error');
  const tree = h.render(saved);
  const findButton = node => {
    if (!node || typeof node !== 'object') return null;
    if (node.type === 'button') return node;
    for (const child of [node.props?.children].flat(Infinity)) {
      const match = findButton(child);
      if (match) return match;
    }
    return null;
  };
  findButton(tree).props.onClick();
  h.render(saved);
  assert.equal(requests.length, 2);
  requests[1].respond([lyric('Available again')]);
  await setImmediate();
  assert.equal(h.status, 'idle');
  assert.equal(h.lines[0].text, 'Available again');
});

test('restored placeholder artist metadata does not pollute the search query', t => {
  const { h, requests } = fixture(t);
  h.render({ ...saved, artist: 'Unknown Artist' });
  assert.equal(new URL(requests[0].url, 'https://syncbeats.test').searchParams.get('q'), 'Coldplay Yellow');
});

test('messy YouTube titles and Topic artists are cleaned before searching', t => {
  const { h, requests } = fixture(t);
  h.render({
    title: 'Kesariya - Brahmāstra | Ranbir Kapoor | Alia Bhatt | Arijit Singh (Official Video)',
    artist: 'Sony Music India - Topic',
    duration: 268,
  });
  assert.equal(
    new URL(requests[0].url, 'https://syncbeats.test').searchParams.get('q'),
    'Sony Music India Kesariya - Brahmāstra',
  );
});

test('plain lyrics render as an unsynced fallback when no timed lyrics exist', async t => {
  const { h, requests } = fixture(t);
  h.render({ title: 'Plain Track', artist: 'Artist', duration: 180 });
  requests[0].respond([{ duration: 180, plainLyrics: 'First line\n\nSecond line' }]);
  await setImmediate();
  assert.equal(h.status, 'idle');
  assert.equal(h.lines.length, 2);
  assert.equal(h.lines[0].unsynced, true);
  assert.equal(h.lines[0].text, 'First line');
  assert.equal(h.lines[1].text, 'Second line');
});

test('sub-second duration jitter does not abort or wipe loaded lyrics', async t => {
  const { h, requests } = fixture(t);
  h.render({ title: 'Steady Track', artist: 'Artist', duration: 200.1 });
  requests[0].respond([lyric('Steady line', 200)]);
  await setImmediate();
  h.render({ title: 'Steady Track', artist: 'Artist', duration: 200.4 });
  assert.equal(requests.length, 1);
  assert.equal(h.lines[0].text, 'Steady line');
});

test('letter-wise lyrics motion scales longer words more and keeps complex scripts intact', () => {
  const { computeLetterFrame, splitWordIntoUnits } = loadTypeScript('lib/lyricsMotion.ts');
  assert.deepEqual(splitWordIntoUnits('yeah'), ['y', 'e', 'a', 'h']);
  assert.deepEqual(splitWordIntoUnits('केसरिया'), ['केसरिया']);

  const quick = computeLetterFrame(0.12, 0.0, 0.2, 0, 2);   // quick "oh"
  const held = computeLetterFrame(0.18, 0.0, 1.2, 0, 4);    // held "yeah"
  assert.ok(quick.scale > 1.0 && quick.liftPx < 0);
  assert.ok(held.scale > quick.scale, 'held word letters swell higher than quick syllables');
  assert.ok(held.opacity > 0.34 && held.opacity <= 1);

  const settled = computeLetterFrame(3.0, 0.0, 1.2, 3, 4);
  assert.equal(settled.opacity, 1);
  assert.equal(settled.scale, 1);
  assert.equal(settled.liftPx, 0);
  assert.equal(settled.settled, true);

  const reduced = computeLetterFrame(0.18, 0.0, 1.2, 0, 4, true);
  assert.equal(reduced.scale, 1);
  assert.equal(reduced.liftPx, 0);
});
