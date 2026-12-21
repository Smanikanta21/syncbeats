import type { Request, Response, NextFunction } from 'express';
import type { Socket } from 'socket.io';
import type {} from '../auth/authMiddleware';

export type AccountResource = 'playlists' | 'profile' | 'settings' | 'devices' | 'interests';
export const accountRoom = (userId: string) => `account:${userId}`;

/** Subscribe only to the identity in a verified token, never a client user ID. */
export function registerAccountSocket(socket: Socket, verify: (token: string) => { sub: string; exp?: number }) {
  let expiry: ReturnType<typeof setTimeout> | undefined;
  let generation = 0;
  const leave = () => {
    generation += 1;
    if (expiry) clearTimeout(expiry);
    const previous = socket.data.accountUserId;
    delete socket.data.accountUserId;
    return previous ? socket.leave(accountRoom(previous)) : undefined;
  };
  socket.on('account:subscribe', async (payload, acknowledge) => {
    const leftPrevious = leave();
    const requestGeneration = generation;
    try {
      await leftPrevious;
      if (generation !== requestGeneration) return;
      const header = socket.handshake?.headers.authorization;
      const token = typeof payload?.token === 'string' ? payload.token : header?.startsWith('Bearer ') ? header.slice(7) : '';
      if (!token || token.length > 16384) throw new Error('Invalid token');
      const identity = verify(token);
      if (typeof identity.sub !== 'string' || !identity.sub.trim()
        || (identity.exp && identity.exp * 1000 <= Date.now())) throw new Error('Expired token');
      await socket.join(accountRoom(identity.sub));
      if (generation !== requestGeneration) {
        if (socket.data.accountUserId !== identity.sub) void socket.leave(accountRoom(identity.sub));
        return;
      }
      socket.data.accountUserId = identity.sub;
      if (identity.exp) {
        const expiresAt = identity.exp * 1000;
        const expire = () => {
          if (generation !== requestGeneration) return;
          const remaining = expiresAt - Date.now();
          if (remaining <= 0) {
            void leave();
            socket.emit('account:expired');
            return;
          }
          expiry = setTimeout(expire, Math.min(remaining, 2147483647));
          expiry.unref?.();
        };
        expire();
      }
      if (typeof acknowledge === 'function') acknowledge({ ok: true });
    } catch {
      if (typeof acknowledge === 'function') acknowledge({ ok: false });
    }
  });
  socket.on('account:unsubscribe', leave);
  socket.on('disconnect', leave);
}

/** Publish only after a successful authenticated write has completed. */
export function accountMutationEvents(resources: AccountResource[], options: {
  matches?: (req: Request) => boolean;
  playlistId?: (req: Request) => string | undefined;
} = {}) {
  return (req: Request, res: Response, next: NextFunction) => {
    if (!['POST', 'PUT', 'PATCH', 'DELETE'].includes(req.method) || options.matches?.(req) === false) return next();
    const playlistId = options.playlistId?.(req);
    const deleted = req.method === 'DELETE' && !req.path.includes('/tracks/');
    const change = { resources, playlistId, action: deleted ? 'deleted' : 'updated' };
    // The app-wide notifier also serves native clients. Give it the route details
    // and let it send a single notification after this request succeeds.
    if (res.locals?.accountNotifier) {
      res.locals.accountChange = change;
      return next();
    }
    res.once('finish', () => {
      if (!req.user?.sub || res.statusCode < 200 || res.statusCode >= 300) return;
      req.app.get('io')?.to(accountRoom(req.user.sub)).emit('account:changed', {
        ...change, timestamp: Date.now(),
      });
    });
    next();
  };
}
