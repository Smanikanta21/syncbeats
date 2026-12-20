import { boundedSearch } from './videoSearch';
import assert from 'node:assert/strict';
import { catalogCache, searchTerm } from './catalogSearch';

export async function testCatalog() {
  for (const input of ['', '  ', ['song'], 'a'.repeat(201), 'a\0b']) assert.equal(searchTerm(input), null);
  assert.equal(searchTerm('  100%_\\  '), '100\\%\\_\\\\');
  let finish!: (value: string) => void;
  const video = boundedSearch(term => term === 'slow'
    ? new Promise<string>(resolve => { finish = resolve; })
    : Promise.resolve(term), 1, 10);
  const pending = video('slow');
  assert.equal(video('slow'), pending);
  await assert.rejects(video('other'), /busy/);
  await assert.rejects(pending, /timed out/);
  await assert.rejects(video('other'), /busy/);
  finish('done');
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(await video('other'), 'other');

  let now = 0;
  let calls = 0;
  const cached = catalogCache(async term => {
    calls++;
    if (term === 'error') throw Error('failed');
    return term === 'empty' ? [] : [term];
  }, () => now);
  const pair = await Promise.all([cached('song'), cached('song')]);
  assert.deepEqual(pair.map(x => x.status), ['miss', 'joined']);
  assert.equal((await cached('song')).status, 'hit');
  assert.equal(calls, 1);
  now = 30_000;
  assert.equal((await cached('song')).status, 'miss');
  for (let i = 0; i < 2; i++) {
    await assert.rejects(cached('error'));
    assert.equal((await cached('empty')).status, 'miss');
  }
  assert.equal(calls, 6);
  for (let i = 0; i < 256; i++) await cached(String(i));
  assert.equal((await cached('song')).status, 'miss');
}
