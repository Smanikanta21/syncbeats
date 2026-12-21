import assert from 'node:assert/strict';
import express, { type Request, type Response, type NextFunction } from 'express';
import { createServer } from 'node:http';
import type {} from '../auth/authMiddleware';

// Run the real router against an isolated in-memory catalog, never a database.
const playlist = { id: 'playlist-a', userId: 'owner', name: 'Before', coverUrl: null,
  sourceType: 'APPLE_MUSIC', sourceId: null, createdAt: new Date(), updatedAt: new Date(), tracks: [{ id: 'track-a' }, { id: 'track-b' }] };
const notifications: { room: string; event: string; change: { playlistId: string } }[] = [];
let summaries = 0;
const prismaPath = require.resolve('../db/prisma');
const authPath = require.resolve('../auth/authMiddleware');
const fakeDb = {
  playlist: {
    findMany: async (query: { where: { userId: string }; select: Record<string, unknown> }) => {
      assert.equal(query.where.userId, 'owner');
      assert.equal(Object.prototype.hasOwnProperty.call(query.select, 'tracks'), false);
      assert.equal(Object.prototype.hasOwnProperty.call(query.select, '_count'), true);
      summaries++;
      const { tracks, userId, ...summary } = playlist;
      return [{ ...summary, _count: { tracks: tracks.length } }];
    },
    findFirst: async ({ where }: { where: { id: string; userId: string } }) =>
      where.id === playlist.id && where.userId === playlist.userId ? playlist : null,
    update: async ({ data }: { data: { name: string } }) => { playlist.name = data.name; return playlist; },
  },
  playlistTrack: {
    delete: async ({ where }: { where: { id: string; playlistId: string } }) => {
      assert.equal(where.playlistId, playlist.id);
      playlist.tracks = playlist.tracks.filter(track => track.id !== where.id);
      return {};
    },
  },
};
require.cache[prismaPath] = { id: prismaPath, filename: prismaPath, loaded: true, exports: { __esModule: true, default: fakeDb } } as NodeModule;
require.cache[authPath] = { id: authPath, filename: authPath, loaded: true, exports: {
  requireAuth: (req: Request, res: Response, next: NextFunction) => {
    if (req.headers.authorization !== 'Bearer fixture-owner') return res.status(401).json({ error: 'Unauthorized' });
    req.user = { sub: 'owner', email: 'fixture@example.test', name: 'Fixture' };
    next();
  },
} } as NodeModule;
const router = require('./PlaylistRoutes').default;

async function main() {
  const app = express();
  app.use(express.json());
  app.set('io', { to: (room: string) => ({ emit: (event: string, change: { playlistId: string }) => notifications.push({ room, event, change }) }) });
  app.use('/api/playlists', router);
  const server = createServer(app);
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const address = server.address() as { port: number };
  const url = `http://127.0.0.1:${address.port}/api/playlists`;
  const headers = { Authorization: 'Bearer fixture-owner', 'Content-Type': 'application/json' };
  try {
    assert.equal((await fetch(url)).status, 401);
    let data = await (await fetch(url, { headers })).json() as { playlists: { name: string; trackCount: number; tracks?: unknown }[] };
    assert.equal(data.playlists[0].trackCount, 2);
    assert.equal(Object.prototype.hasOwnProperty.call(data.playlists[0], 'tracks'), false);
    assert.equal(notifications.length, 0);
    assert.equal((await fetch(`${url}/playlist-a`, { headers, method: 'PUT', body: JSON.stringify({ name: 'Renamed from another device' }) })).status, 200);
    assert.equal(notifications[0].room, 'account:owner');
    assert.equal(notifications[0].event, 'account:changed');
    assert.equal(notifications[0].change.playlistId, 'playlist-a');
    assert.equal((await fetch(`${url}/playlist-a/tracks/track-a`, { headers, method: 'DELETE' })).status, 200);
    data = await (await fetch(url, { headers })).json() as typeof data;
    assert.equal(data.playlists[0].name, 'Renamed from another device');
    assert.equal(data.playlists[0].trackCount, 1);
    const eventsBeforeFailure = notifications.length;
    assert.equal((await fetch(`${url}/someone-elses-playlist`, { headers, method: 'PUT', body: JSON.stringify({ name: 'Denied' }) })).status, 404);
    assert.equal(notifications.length, eventsBeforeFailure);
    assert.equal(summaries, 2);
    console.log('Playlist HTTP summaries, cross-device rename/removal notifications, and ownership checks passed.');
  } finally {
    await new Promise<void>(resolve => server.close(() => resolve()));
  }
}
void main().catch(error => { console.error(error); process.exitCode = 1; });
