import assert from 'node:assert/strict';
import test from 'node:test';
import { loadTypeScript } from './loadTypeScript.mjs';

const { MemoryChunkStore } = loadTypeScript('lib/memoryChunkStore.ts');
const put = (store, index, data) => new Promise((resolve, reject) => store.put(index, data, error => error ? reject(error) : resolve()));
const get = (store, index, options = {}) => new Promise((resolve, reject) => store.get(index, options, (error, data) => error ? reject(error) : resolve(data)));

test('P2P pieces stay in memory and preserve Buffer compatibility and range reads', async () => {
  const store = new MemoryChunkStore(4, { length: 8 });
  const input = Buffer.from('abcd');
  await put(store, 0, input);
  input[0] = 0;
  const range = await get(store, 0, { offset: 1, length: 2 });
  assert.ok(Buffer.isBuffer(range));
  assert.equal(range.toString(), 'bc');
  range[0] = 0;
  assert.equal((await get(store, 0)).toString(), 'abcd');
  assert.equal(store.length, 8);
});

test('destroy releases P2P audio and stops further writes', async () => {
  const store = new MemoryChunkStore(4);
  await put(store, 0, new Uint8Array([1, 2]));
  await new Promise(resolve => store.destroy(resolve));
  await assert.rejects(get(store, 0), /unavailable/);
  await assert.rejects(put(store, 1, new Uint8Array([3])), /closed/);
});
