import { RequestHandler } from 'express';
import { Server, Socket } from 'socket.io';
import { AuthService } from '../auth/AuthService';
import { randomUUID } from 'node:crypto';

import { accountRoom, registerAccountSocket, type AccountResource } from '../utils/accountChanges';

const auth = new AuthService();

export function registerAccountUpdates(socket: Socket): void {
  registerAccountSocket(socket, token => {
    const verified = auth.verifyToken(token);
    if (!Number.isFinite(verified.exp)) throw new Error('Invalid account session');
    return verified;
  });
}

export const accountUpdateNotifications = (io: Server): RequestHandler => (req, res, next) => {
  res.locals.accountNotifier = true;
  res.once('finish', () => {
    if (!['POST', 'PUT', 'PATCH', 'DELETE'].includes(req.method) || res.statusCode < 200 || res.statusCode >= 300 || !req.user?.sub) return;
    const path = req.originalUrl.split('?')[0];
    let kind: string | undefined;
    if (/^\/api\/playlists(?:\/|$)/.test(path) || /^\/spotify\/(import|my-playlists)/.test(path) || /^\/(api\/)?bridge\/songs\//.test(path) || path === '/api/bridge/resolve') kind = 'library';
    else if (path === '/auth/me' || /^\/users\/me(?:\/|$)/.test(path)) kind = 'profile';
    else if (/^\/devices(?:\/|$)/.test(path)) kind = 'devices';
    else if (/^\/recommendations\/(profile|events)/.test(path) || /^\/search\/interests/.test(path)) kind = 'interests';
    const change = res.locals.accountChange as { resources: AccountResource[] } | undefined;
    if (!kind && change) kind = change.resources.includes('playlists') ? 'library' : change.resources[0];
    if (!kind) return;
    const resources = kind === 'library' ? ['playlists'] : kind === 'profile' ? ['profile', 'settings'] : [kind];
    io.to(accountRoom(req.user.sub)).emit('account:changed', {
      kind, revision: randomUUID(), resources, ...change, timestamp: Date.now(),
    });
  });
  next();
};
