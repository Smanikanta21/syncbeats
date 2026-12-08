import assert from 'node:assert/strict';
import test from 'node:test';
import { loadTypeScript } from './loadTypeScript.mjs';
import { Smartphone, Tablet } from 'lucide-react';

const { classifyBrowserDevice, browserDeviceAnnouncement } = loadTypeScript('lib/browserDevice.ts');
const { getDeviceIcon } = loadTypeScript('lib/deviceNaming.ts');
const android = classifyBrowserDevice({ userAgent: 'Mozilla/5.0 (Linux; Android 14; Pixel 8) Chrome/130 Mobile Safari/537.36' });

test('a browser participant with only an account name publishes Android phone identity', () => {
  assert.deepEqual(browserDeviceAnnouncement(android, {}), { deviceName: 'Android', deviceType: 'mobile' });
});
test('generic speaker metadata is replaced, while a user-assigned model name is retained', () => {
  assert.deepEqual(browserDeviceAnnouncement(android, { outputDeviceName: 'System Default', outputDeviceType: 'speakers' }),
    { deviceName: 'Android', deviceType: 'mobile' });
  assert.deepEqual(browserDeviceAnnouncement(android, { outputDeviceName: 'Pixel 8', outputDeviceType: 'speakers' }),
    { deviceName: 'Pixel 8', deviceType: 'mobile' });
});
test('repeated snapshots do not produce identity update loops', () => {
  assert.equal(browserDeviceAnnouncement(android, { outputDeviceName: 'Android', outputDeviceType: 'mobile' }), undefined);
});
test('Android tablets and desktop-mode iPads announce tablet identity', () => {
  const tablet = classifyBrowserDevice({ userAgent: 'Mozilla/5.0 (Linux; Android 14; Tablet) Chrome/130 Safari/537.36' });
  assert.deepEqual(browserDeviceAnnouncement(tablet, {}), { deviceName: 'Android tablet', deviceType: 'tablet' });
  const ipad = classifyBrowserDevice({ userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X)', platform: 'MacIntel', maxTouchPoints: 5 });
  assert.deepEqual(browserDeviceAnnouncement(ipad, {}), { deviceName: 'iPad', deviceType: 'tablet' });
});
test('model names select phone icons and tablet identity takes priority', () => {
  for (const name of ['Pixel 8', 'Samsung Galaxy S24', 'SM-S918B', 'OnePlus 12', 'Redmi Note 13']) {
    assert.equal(getDeviceIcon(name, 'speakers'), Smartphone);
  }
  assert.equal(getDeviceIcon('iPad', 'speakers'), Tablet);
  assert.equal(getDeviceIcon('Android tablet', 'tablet'), Tablet);
});
