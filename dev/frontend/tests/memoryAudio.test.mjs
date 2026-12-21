import assert from 'node:assert/strict';
import test from 'node:test';
import { loadTypeScript } from './loadTypeScript.mjs';

const { MemoryAudioCache, rememberLocalFile, getTrack, removeTrack, clearMemoryAudio } = loadTypeScript('lib/memoryAudio.ts');

test('compressed RAM cache keeps only current/next tracks and evicts least recently used data', () => {
  const cache = new MemoryAudioCache(2, 20);
  const first = new Blob(['first']);
  cache.put('track-one', first);
  cache.put('track-two', new Blob(['second']));
  assert.equal(cache.get('track-one'), first);
  cache.put('track-three', new Blob(['third']));
  assert.equal(cache.get('track-two'), null);
  assert.equal(cache.get('track-one'), first);
  assert.equal(cache.size, 2);
});

test('RAM limits reject an oversized track without discarding a valid prepared track', () => {
  const cache = new MemoryAudioCache(2, 8);
  const valid = new Blob(['song']);
  cache.put('one', valid);
  assert.equal(cache.put('large', new Blob(['123456789'])), false);
  assert.equal(cache.get('one'), valid);
  cache.put('two', new Blob(['12345']));
  assert.equal(cache.get('one'), null);
  assert.equal(cache.bytes, 5);
});

test('YouTube metadata variants share one in-memory identity', () => {
  const cache = new MemoryAudioCache();
  const bytes = new Blob(['audio']);
  cache.put('youtube:abcdefghijk?title=fixture', bytes);
  assert.equal(cache.get('youtube:abcdefghijk'), bytes);
  cache.clear();
  assert.equal(cache.size, 0);
});

test('queued local files retain their original reference only for this page session', async () => {
  clearMemoryAudio();
  const file = new Blob(['user file']);
  await rememberLocalFile('ws-p2p:fixture', file);
  assert.equal(await getTrack('ws-p2p:fixture'), file);
  await removeTrack('ws-p2p:fixture');
  assert.equal(await getTrack('ws-p2p:fixture'), null);
  await rememberLocalFile('ws-p2p:fixture', file);
  clearMemoryAudio();
  assert.equal(await getTrack('ws-p2p:fixture'), null);
});
