import assert from 'node:assert/strict';
import test from 'node:test';
import { loadTypeScript } from './loadTypeScript.mjs';

const { attachCatalogStream, isStreamTrack } = loadTypeScript('lib/catalogStream.ts');

function fixture() {
  const media = Object.assign(new EventTarget(), {
    readyState: 0, duration: NaN, loop: true, src: '', loads: [],
    pause() {}, load() { this.loads.push(this.src); },
    removeAttribute(key) { this[key] = ''; },
  });
  const events = [];
  const release = attachCatalogStream(media, '/api', '123456', 'abcdefghijk', {
    ready: () => events.push('ready'), duration: value => events.push(value),
    buffering: value => events.push(value ? 'waiting' : 'playable'),
    failed: () => events.push('failed'),
  });
  return { media, events, release, fire: name => media.dispatchEvent(new Event(name)) };
}

test('catalog references stream while local files use the original player', () => {
  assert.equal(isStreamTrack('youtube:abcdefghijk?thumb=cover'), true);
  assert.equal(isStreamTrack('ws-p2p:yt:abcdefghijk'), true);
  assert.equal(isStreamTrack('ws-p2p:local-file'), false);
  assert.equal(isStreamTrack(null), false);
});

test('browser owns CDN transfer and signals readiness before the entire song is loaded', t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { media, events, release, fire } = fixture();
  try {
    assert.deepEqual(media.loads, ['/api/rooms/123456/yt-resolve?videoId=abcdefghijk']);
    assert.equal(media.crossOrigin, 'anonymous');
    assert.equal(media.loop, false);
    media.duration = 140;
    media.readyState = 1;
    fire('durationchange');
    assert.deepEqual(events, ['waiting', 140]);
    media.readyState = 3;
    fire('canplay');
    assert.equal(events.at(-1), 'ready');
    fire('seeking');
    fire('seeked');
    t.mock.timers.tick(200);
    assert.equal(events.at(-1), 'playable');
    for (const [start, end] of [['waiting', 'playing'], ['seeking', 'seeked']]) {
      fire(start);
      t.mock.timers.tick(120);
      assert.equal(events.at(-1), 'waiting');
      fire(end);
      assert.equal(events.at(-1), 'playable');
    }
    assert.equal(events.filter(e => e === 'ready').length, 1);
  } finally { release(); }
  const count = events.length;
  fire('canplay');
  fire('error');
  assert.equal(events.length, count);
  assert.equal(media.src, '');
});

test('one CDN link refresh, then stop loading and allow retry without a file fallback', () => {
  const { media, events, release, fire } = fixture();
  fire('error');
  assert.match(media.src, /yt-resolve\?videoId=abcdefghijk&refresh=1$/);
  fire('error');
  assert.equal(events.at(-1), 'failed');
  assert.equal(media.src, '');
  release();
  assert.equal(media.loads.length, 3);
});
