import assert from 'node:assert/strict';
import test from 'node:test';
import { loadTypeScript } from './loadTypeScript.mjs';

const { attachCatalogStream, isStreamTrack } = loadTypeScript('lib/catalogStream.ts');
const flush = () => new Promise(resolve => setImmediate(resolve));
const ok = () => Response.json({ provider: 'rapidapi', url: 'https://cdn.invalid/audio' });

function fixture(t, respond = ok) {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const media = Object.assign(new EventTarget(), {
    readyState: 0, duration: NaN, loop: true, src: '', loads: [],
    pause() {}, load() { this.loads.push(this.src); },
    removeAttribute(key) { this[key] = ''; },
  });
  const events = [], calls = [];
  const release = attachCatalogStream(media, '/api', '123456', 'abcdefghijk', {
    ready: () => events.push('ready'), duration: value => events.push(value),
    buffering: value => events.push(value ? 'waiting' : 'playable'),
    phase: value => events.push(value),
    failed: (message, delay) => events.push({message,delay}),
  }, { fetcher: async (url, init) => { calls.push({url, init}); return respond(calls.length); } });
  t.after(release);
  return { media, events, calls, release, fire: name => media.dispatchEvent(new Event(name)) };
}

test('catalog references stream while local files use the original player', () => {
  assert.equal(isStreamTrack('youtube:abcdefghijk?thumb=cover'), true);
  assert.equal(isStreamTrack('ws-p2p:yt:abcdefghijk'), true);
  assert.equal(isStreamTrack('ws-p2p:local-file'), false);
  assert.equal(isStreamTrack(null), false);
});

test('one metadata request, anonymous CDN stream and no spinner for fast seeks', async t => {
  const { media, events, calls, release, fire } = fixture(t);
  await flush();
  assert.equal(calls[0].url, '/api/rooms/123456/yt-resolve?videoId=abcdefghijk&format=json');
  assert.deepEqual(media.loads, ['https://cdn.invalid/audio']);
  assert.equal(media.crossOrigin, 'anonymous');
  assert.equal(media.loop, false);
  media.duration = 140;
  media.readyState = 1;
  fire('durationchange');
  assert.deepEqual(events, ['connecting', 'waiting', 'buffering', 140]);
  media.readyState = 3;
  fire('canplay');
  assert.equal(events.at(-1), 'ready');
  fire('seeking');
  fire('seeked');
  t.mock.timers.tick(200);
  assert.equal(events.at(-1), 'playable');
  for (const [start,end] of [['waiting','playing'],['seeking','seeked']]) {
    fire(start);
    t.mock.timers.tick(120);
    assert.equal(events.at(-1), 'waiting');
    fire(end);
    assert.equal(events.at(-1), 'playable');
  }
  assert.equal(events.filter(e => e === 'ready').length, 1);
  release();
  const count = events.length;
  fire('canplay');
  fire('error');
  assert.equal(events.length, count);
  assert.equal(media.src, '');
});

test('a CDN failure waits for the server refresh window, then retries once', async t => {
  const { calls, events, fire } = fixture(t);
  await flush();
  fire('error');
  assert.equal(events.at(-1), 'retrying');
  t.mock.timers.tick(3000);
  assert.equal(calls.length, 1);
  t.mock.timers.tick(100);
  await flush();
  assert.match(calls[1].url, /&refresh=1$/);
  fire('error');
  assert.equal(events.at(-1).message, 'Stream interrupted');
  assert.equal(calls.length, 2);
});

test('busy response honors retry-after and cancellation prevents a stale retry', async t => {
  const { calls, events, release } = fixture(t, () => new Response(null, { status: 503, headers: { 'Retry-After': '5' } }));
  await flush();
  assert.equal(events.at(-1), 'retrying');
  t.mock.timers.tick(4999);
  assert.equal(calls.length, 1);
  release();
  t.mock.timers.tick(10000);
  assert.equal(calls.length, 1);
  assert.ok(calls[0].init.signal.aborted);
});

for (const status of [502, 504, 429]) {
  test('avoid repeated lookup during cooldown for ' + status, async t => {
    const { calls, events } = fixture(t, () => Response.json({ error: "unavailable" }, { status }));
    await flush();
    assert.equal(events.at(-1).delay, status === 429 ? 60000 : 15000);
    t.mock.timers.tick(20000);
    assert.equal(calls.length, 1);
  });
}

test('late resolver cannot resurrect a skipped track', async t => {
  let finish;
  const { media, release } = fixture(t, () => new Promise(r => { finish = r; }));
  release();
  finish(ok());
  await flush();
  assert.deepEqual(media.loads, ['']);
});

test('hung lookup ends on a single deadline and aborts the network request', t => {
  const { calls, events } = fixture(t, () => new Promise(() => {}));
  t.mock.timers.tick(9500);
  assert.ok(calls[0].init.signal.aborted);
  assert.equal(events.at(-1).message, 'Stream took too long');
});

test('temporary gateway errors retry once before showing an error', async t => {
  const { calls, events, media } = fixture(t, n => n === 1 ? new Response('Bad gateway', {status:502}) : ok());
  await flush();
  assert.equal(events.at(-1), 'retrying');
  t.mock.timers.tick(850);
  await flush();
  assert.equal(calls.length, 2);
  assert.equal(media.src, 'https://cdn.invalid/audio');
});

test('a valid late lookup leaves time for CDN buffering without changing the room deadline', async t => {
  let finish;
  const { events, media, fire } = fixture(t, () => new Promise(r => { finish = r; }));
  t.mock.timers.tick(8000);
  finish(ok());
  await flush();
  t.mock.timers.tick(7000);
  media.readyState = 3;
  fire('canplay');
  assert.equal(events.at(-1), 'ready');
  t.mock.timers.tick(15000);
  assert.equal(events.at(-1), 'ready');
});

test('slow CDN progress can outlive the room gate but cannot keep a listener waiting forever', async t => {
  const { events, fire } = fixture(t);
  await flush();
  for (let index = 0; index < 3; index++) {
    t.mock.timers.tick(9000);
    fire('progress');
    assert.equal(events.at(-1), 'buffering');
  }
  t.mock.timers.tick(3000);
  assert.equal(events.at(-1).message, 'Stream took too long');
});

test('progress followed by ten seconds of silence releases the media', async t => {
  const { events, fire, media } = fixture(t);
  await flush();
  t.mock.timers.tick(8000);
  fire('progress');
  t.mock.timers.tick(10000);
  assert.equal(events.at(-1).message, 'Stream stalled');
  assert.equal(media.src, '');
});
