import { accountMutationEvents } from '../utils/accountChanges';
import { deviceUserAgent } from '../utils/clientDevice';
// handlers/DeviceRoutes.ts - /devices REST endpoints

import { Router, Request, Response } from 'express';
import { requireAuth } from '../auth/authMiddleware';
import { DeviceRepository } from '../db/DeviceRepository';

const repo = new DeviceRepository();

export function createDeviceRoutes(): Router {
  const router = Router();
  router.use(accountMutationEvents(['devices']));

  function getDeviceContext(req: Request): { deviceKey: string | null; userAgent: string | null } {
    const deviceId = req.header('x-device-id');
    return {
      deviceKey: deviceId?.trim() || null,
      userAgent: deviceUserAgent(req.header('user-agent'), req.header('x-client-device')),
    };
  }

  router.get('/mine', requireAuth, async (req: Request, res: Response) => {
    try {
      const { deviceKey, userAgent } = getDeviceContext(req);
      if (deviceKey) {
        await repo.ensureForUser(req.user!.sub, deviceKey, userAgent, req.user!.name);
      }
      const devices = await repo.listByUser(req.user!.sub);

      const io = req.app.get('io');
      const deviceRoomMap = new Map<string, { roomId: string | null; isOnline: boolean }>();
      if (io) {
        const activeSockets = await io.fetchSockets();
        for (const s of activeSockets) {
          const sUserId = (s.data as any)?.userId;
          const sDeviceId = (s.data as any)?.deviceId;
          if (sUserId === req.user!.sub && sDeviceId) {
            const room = Array.from(s.rooms).find(r => (r as string) !== s.id && !(r as string).startsWith('user:'));
            deviceRoomMap.set(sDeviceId as string, {
              roomId: (room as string) || null,
              isOnline: true,
            });
          }
        }
      }

      const now = Date.now();
      const enrichedDevices = devices.map(d => {
        const activeInfo = deviceRoomMap.get(d.device_key);
        const isOnline = activeInfo ? true : (now - d.last_seen_at.getTime() < 60000);
        return {
          ...d,
          isOnline,
          roomId: activeInfo?.roomId || null,
        };
      });

      res.json({ devices: enrichedDevices });
    } catch (err) {
      console.error('[Devices] mine error:', err);
      res.status(500).json({ error: 'Failed to fetch devices' });
    }
  });

  router.patch('/:deviceId', requireAuth, async (req: Request, res: Response) => {
    const deviceId = req.params['deviceId'] as string;
    const { name } = req.body as { name?: string };

    if (!name?.trim()) {
      res.status(400).json({ error: 'name is required' });
      return;
    }

    try {
      const device = await repo.rename(req.user!.sub, deviceId, name);
      if (!device) {
        res.status(404).json({ error: 'Device not found' });
        return;
      }
      res.json({ device });
    } catch (err) {
      console.error('[Devices] rename error:', err);
      const msg = err instanceof Error ? err.message : String(err);
      res.status(500).json({ error: msg });
    }
  });

  router.delete('/:deviceId', requireAuth, async (req: Request, res: Response) => {
    const deviceId = req.params['deviceId'] as string;

    try {
      const success = await repo.remove(req.user!.sub, deviceId);
      if (!success) {
        res.status(404).json({ error: 'Device not found' });
        return;
      }
      res.json({ ok: true });
    } catch (err) {
      console.error('[Devices] remove error:', err);
      const msg = err instanceof Error ? err.message : String(err);
      res.status(500).json({ error: msg });
    }
  });

  router.post('/replace', requireAuth, async (req: Request, res: Response) => {
    const { targetDeviceId } = req.body as { targetDeviceId?: string };
    const { deviceKey, userAgent } = getDeviceContext(req);

    if (!targetDeviceId?.trim()) {
      res.status(400).json({ error: 'targetDeviceId is required' });
      return;
    }

    if (!deviceKey) {
      res.status(400).json({ error: 'x-device-id is required' });
      return;
    }

    try {
      const result = await repo.replaceCurrentWithExisting(
        req.user!.sub,
        deviceKey,
        targetDeviceId,
        userAgent,
      );

      if (!result) {
        res.status(404).json({ error: 'Target device not found' });
        return;
      }

      const { device, oldDeviceKey } = result;

      // Emit logout event to old browser session
      const io = req.app.get('io');
      if (io && oldDeviceKey) {
        io.to(oldDeviceKey).emit('device:logout', { reason: 'replaced' });
      }

      res.json({ device });
    } catch (err) {
      console.error('[Devices] replace error:', err);
      const msg = err instanceof Error ? err.message : String(err);
      res.status(500).json({ error: msg });
    }
  });

  return router;
}
