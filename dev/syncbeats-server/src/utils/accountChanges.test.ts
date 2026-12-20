import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import type { Request, Response } from 'express';
import type { Socket } from 'socket.io';
import { accountMutationEvents, accountRoom, registerAccountSocket } from './accountChanges';

function socketFixture() {
  const handlers = new Map<string, (...args: unknown[]) => unknown>();
  const rooms = new Set<string>();
  const socket = { data: {} as Record<string, unknown>,
    join: async (room: string) => { rooms.add(room); },
    leave: (room: string) => { rooms.delete(room); },
    on: (event: string, listener: (...args: unknown[]) => unknown) => { handlers.set(event, listener); },
  };
  return { socket, rooms, handlers };
}

async function main() {
  const fixture = socketFixture();
  registerAccountSocket(fixture.socket as unknown as Socket, token => {
    if (token !== 'valid') throw new Error('Invalid signature');
    return { sub: 'verified-account' };
  });
  let accepted: unknown;
  await fixture.handlers.get('account:subscribe')!({ token: 'valid', userId: 'someone-else' }, (value: unknown) => { accepted = value; });
  assert.deepEqual([...fixture.rooms], [accountRoom('verified-account')]);
  assert.deepEqual(accepted, { ok: true });
  await fixture.handlers.get('account:subscribe')!({ token: 'forged' }, (value: unknown) => { accepted = value; });
  assert.equal(fixture.rooms.size, 0);
  assert.deepEqual(accepted, { ok: false });

  const racing = socketFixture();
  let finishJoin: (() => void) | undefined;
  racing.socket.join = async room => {
    racing.rooms.add(room);
    if (room === accountRoom('old-account')) await new Promise<void>(resolve => { finishJoin = resolve; });
  };
  registerAccountSocket(racing.socket as unknown as Socket, token => ({ sub: token }));
  const oldJoin = racing.handlers.get('account:subscribe')!({ token: 'old-account' });
  await new Promise<void>(resolve => setImmediate(resolve));
  await racing.handlers.get('account:subscribe')!({ token: 'new-account' });
  finishJoin!();
  await oldJoin;
  assert.deepEqual([...racing.rooms], [accountRoom('new-account')]);
  racing.handlers.get('account:unsubscribe')!();
  assert.equal(racing.rooms.size, 0);

  const published: unknown[] = [];
  const request = { method: 'PUT', path: '/playlist', user: { sub: 'owner' },
    app: { get: () => ({ to: (room: string) => ({ emit: (event: string, value: unknown) => published.push({ room, event, value }) }) }) },
  } as unknown as Request;
  const middleware = accountMutationEvents(['playlists'], { playlistId: () => 'playlist' });
  const response = Object.assign(new EventEmitter(), { statusCode: 200 });
  middleware(request, response as unknown as Response, () => {});
  assert.equal(published.length, 0);
  response.emit('finish');
  assert.equal(published.length, 1);
  assert.equal((published[0] as { room: string }).room, accountRoom('owner'));
  for (const statusCode of [400, 401, 404, 500]) {
    const failed = Object.assign(new EventEmitter(), { statusCode });
    middleware(request, failed as unknown as Response, () => {});
    failed.emit('finish');
  }
  assert.equal(published.length, 1);
  console.log('Account subscriptions, account isolation, session races, and successful-write notifications passed.');
}

void main().catch(error => { console.error(error); process.exitCode = 1; });
