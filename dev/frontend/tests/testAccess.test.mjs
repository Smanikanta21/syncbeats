import assert from 'node:assert/strict';
import { afterEach, beforeEach, test } from 'node:test';
import { loadTypeScript } from './loadTypeScript.mjs';

let token;
const { requireTestOwner } = loadTypeScript('lib/testAccess.ts', {
  'server-only': {},
  'next/headers': { cookies: async () => ({ get: key => key === 'sb_token' ? { value: token } : undefined }) },
  'next/navigation': {
    redirect(location) { throw new Error(location); },
    notFound() { throw new Error('not found'); },
  },
});

const originalEnv = process.env;
const owner = { id: 'owner', email_verified_at: '2026-01-01T00:00:00Z' };
const calls = [];
let replies;
beforeEach(t => {
  process.env = { ...originalEnv, SYNCBEATS_TEST_USER_ID: 'owner', INTERNAL_BACKEND_URL: 'https://backend.invalid/' };
  token = 'session';
  replies = [];
  calls.length = 0;
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    calls.push({ url, options });
    const reply = replies.shift();
    if (!reply) throw new Error('backend unavailable');
    return typeof reply === 'number' ? new Response(null, { status: reply }) : Response.json(reply);
  });
});
afterEach(() => { process.env = originalEnv; });

test('the preview stays closed without an owner setting', async () => {
  delete process.env.SYNCBEATS_TEST_USER_ID;
  await assert.rejects(requireTestOwner(), /not found/);
  assert.equal(calls.length, 0);
});

test('login preserves the requested preview for missing or expired sessions', async () => {
  token = undefined;
  await assert.rejects(requireTestOwner(), { message: '/login?returnTo=%2Ftest' });
  assert.equal(calls.length, 0);
  token = 'expired';
  replies.push(401);
  await assert.rejects(requireTestOwner('123456'), { message: '/login?returnTo=%2Ftest%2Froom%2F123456' });
});

test('other and unverified accounts cannot reach either route or trigger room queries', async () => {
  for (const user of [{ ...owner, id: 'other' }, { ...owner, email_verified_at: null }]) {
    replies.push({ user }, { user });
    await assert.rejects(requireTestOwner(), /not found/);
    await assert.rejects(requireTestOwner('123456'), /not found/);
  }
  assert.deepEqual(calls.map(c => c.url), Array(4).fill('https://backend.invalid/auth/me'));
});

test('every access requires a fresh session and a current hosted room for a deep link', async () => {
  const rooms = [
    { id: '012345', host_id: 'owner', ended_at: null },
    { id: '654321', host_id: 'other', ended_at: null },
    { id: '222222', host_id: 'owner', ended_at: '2026-01-01' },
    { id: 'invalid', host_id: 'owner', ended_at: null },
  ];
  for (let i = 0; i < 4; i++) replies.push({ user: owner }, { rooms });
  assert.deepEqual(await requireTestOwner(), ['012345']);
  assert.deepEqual(await requireTestOwner('012345'), ['012345']);
  for (const id of ['654321', '222222', 'invalid']) await assert.rejects(requireTestOwner(id), /not found/);
  assert.equal(calls.length, 8);
  for (const [i, { url, options }] of calls.entries()) {
    assert.equal(url, 'https://backend.invalid/' + (i % 2 ? 'rooms/mine' : 'auth/me'));
    assert.deepEqual(options.headers, { Authorization: 'Bearer session' });
    assert.equal(options.redirect, 'error');
    assert.equal(options.cache, 'no-store');
    assert.ok(options.signal instanceof AbortSignal);
  }
});

test('upstream errors and malformed responses never grant access', async () => {
  for (const responses of [[], [503], [{}], [{ user: owner }, 502], [{ user: owner }, {}]]) {
    replies = responses;
    await assert.rejects(requireTestOwner(), /not found/);
  }
});
