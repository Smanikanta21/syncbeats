import assert from 'node:assert/strict';
import test from 'node:test';
import { loadTypeScript } from './loadTypeScript.mjs';
import { Smartphone, Tablet } from 'lucide-react';

const { classifyBrowserDevice, savedDeviceKind, browserDeviceAnnouncement } = loadTypeScript('lib/browserDevice.ts');
const { getDeviceIcon } = loadTypeScript('lib/deviceNaming.ts');
const desktopSafari = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15) AppleWebKit/605.1.15 Version/18.0 Safari/605.1.15';
const android = classifyBrowserDevice({ userAgent: 'Mozilla/5.0 (Linux; Android 14; Pixel 8) Chrome/130 Mobile Safari/537.36' });

test('desktop-mode iPad Safari is a tablet and a real Mac remains a laptop', () => {
  assert.deepEqual(classifyBrowserDevice({ userAgent: desktopSafari, platform: 'MacIntel', maxTouchPoints: 5 }), { name: 'iPad', type: 'tablet' });
  assert.deepEqual(classifyBrowserDevice({ userAgent: desktopSafari, platform: 'MacIntel', maxTouchPoints: 0 }), { name: 'Mac', type: 'laptop' });
});

test('phone and tablet user agents retain their device classes', () => {
  assert.equal(classifyBrowserDevice({ userAgent: 'Mozilla/5.0 (iPad; CPU OS 18_0)' }).name, 'iPad');
  assert.equal(classifyBrowserDevice({ userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0)' }).type, 'mobile');
  assert.equal(classifyBrowserDevice({ userAgent: 'Mozilla/5.0 (Linux; Android 14; Tablet)' }).type, 'tablet');
});

test('saved desktop-mode iPad hints take precedence over Macintosh', () => {
  const hinted = `${desktopSafari} SyncBeatsDevice/iPad`;
  assert.deepEqual(classifyBrowserDevice({userAgent: hinted}), {name:'iPad', type:'tablet'});
  assert.equal(savedDeviceKind(hinted), 'Tablet');
  assert.equal(savedDeviceKind(desktopSafari), 'Mac');
});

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
