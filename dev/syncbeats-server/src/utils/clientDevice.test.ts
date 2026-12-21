import assert from 'node:assert/strict';
import { correctedDeviceName, defaultDeviceName, deviceUserAgent } from './clientDevice';

const ua = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15) AppleWebKit/605.1.15 Version/18.0 Safari/605.1.15';
assert.match(deviceUserAgent(ua, 'ipad')!, /SyncBeatsDevice\/iPad$/);
assert.equal(deviceUserAgent(ua, undefined), ua);
assert.equal(deviceUserAgent('Mozilla/5.0 (iPad; CPU OS 18_0)', 'ipad'), 'Mozilla/5.0 (iPad; CPU OS 18_0)');
assert.equal(deviceUserAgent('Mozilla/5.0 (Windows NT 10.0)', 'ipad'), 'Mozilla/5.0 (Windows NT 10.0)');
assert.equal(deviceUserAgent(undefined, 'ipad'), null);
console.log('iPad desktop-UA hint checks passed.');

const ipadUA = deviceUserAgent(ua, 'ipad');
const mobileIPad = 'Mozilla/5.0 (iPad; CPU OS 18_0 like Mac OS X) AppleWebKit/605.1.15 Version/18.0 Mobile/15E148 Safari/604.1';
assert.equal(defaultDeviceName('Abhinay', ipadUA), "Abhinay's iPad");
assert.equal(defaultDeviceName('Abhinay', mobileIPad), "Abhinay's iPad");
for (const oldName of ['Mac', 'iPhone', 'iPhone 2', "Abhinay's Mac (Safari)", "Abhinay's iPhone", "Abhinay's iPad (Safari)"]) {
  assert.equal(correctedDeviceName(oldName, 'Abhinay', ua, ipadUA), "Abhinay's iPad");
  assert.equal(correctedDeviceName(oldName, 'Abhinay', ipadUA, ipadUA), "Abhinay's iPad");
}
for (const custom of ["Abhinay's bedroom", 'Studio Mac', 'Kitchen iPhone', 'Music tablet']) {
  assert.equal(correctedDeviceName(custom, 'Abhinay', ua, ipadUA), custom);
}
assert.equal(defaultDeviceName('Abhinay', ua), "Abhinay's Mac (Safari)");
assert.equal(correctedDeviceName('Custom', 'Abhinay', ua, null), 'Custom');
console.log('iPad saved-name correction and custom-name checks passed.');
