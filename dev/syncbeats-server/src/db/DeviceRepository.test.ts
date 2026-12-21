import assert from 'node:assert/strict';
import express from 'express';
import type { AddressInfo } from 'node:net';

const macUA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15) AppleWebKit/605.1.15 Version/18.0 Safari/605.1.15';
const device = {
  id: 'tablet', userId: 'owner', deviceKey: 'ipad-browser', name: "Abhinay's Mac (Safari)",
  userAgent: macUA, ip: null, createdAt: new Date(), updatedAt: new Date(), lastSeenAt: new Date(),
};
// Isolate the repository/route fixture from any configured application database.
const prismaPath = require.resolve('./prisma');
require.cache[prismaPath] = { exports: { __esModule: true, default: { device: {
  findUnique: async () => ({ ...device }),
  update: async ({ data }: { data: Partial<typeof device> }) => Object.assign(device, data),
  findMany: async () => [{ ...device }],
} } } } as NodeModule;
const authPath = require.resolve('../auth/authMiddleware');
require.cache[authPath] = { exports: { requireAuth: (
  req: express.Request, _res: express.Response, next: express.NextFunction,
) => { req.user = { sub: 'owner', name: 'Abhinay', email: 'fixture@example.test' }; next(); } } } as NodeModule;

const { createDeviceRoutes } = require('../handlers/DeviceRoutes') as typeof import('../handlers/DeviceRoutes');
const app = express();
app.use('/devices', createDeviceRoutes());
const server = app.listen(0, '127.0.0.1');

async function run() {
  if (!server.listening) await new Promise<void>(resolve => server.once('listening', resolve));
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/devices/mine`;
  async function read(ua: string, hint?: string) {
    const response = await fetch(url, { headers: {
      'user-agent': ua, 'x-device-id': device.deviceKey, ...(hint ? { 'x-client-device': hint } : {}),
    } });
    assert.equal(response.status, 200);
    return (await response.json() as { devices: { name: string; user_agent: string }[] }).devices[0];
  }
  const corrected = await read(macUA, 'ipad');
  assert.equal(corrected.name, "Abhinay's iPad");
  assert.match(corrected.user_agent, /SyncBeatsDevice\/iPad$/);
  const mobileUA = 'Mozilla/5.0 (iPad; CPU OS 18_0 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148 Safari/604.1';
  assert.equal((await read(mobileUA)).name, "Abhinay's iPad");
  assert.equal((await read(macUA, 'ipad')).name, "Abhinay's iPad");
  device.name = 'Kitchen tablet';
  assert.equal((await read(macUA, 'ipad')).name, 'Kitchen tablet');
  device.name = 'Mac';
  assert.equal((await read(macUA)).name, "Abhinay's Mac (Safari)");
  console.log('Device list HTTP refresh: iPad hints persist, mode switching is stable, custom names preserved.');
}
run().catch(error => { console.error(error); process.exitCode = 1; }).finally(() => server.close());
