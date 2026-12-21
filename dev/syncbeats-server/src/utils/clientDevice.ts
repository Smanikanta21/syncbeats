import { UAParser } from 'ua-parser-js';

export function isIPadUserAgent(userAgent: string | null | undefined): boolean {
  return !!userAgent && /iPad/i.test(userAgent);
}

/** iPadOS desktop Safari masks its model in the UA; the browser supplies a display-only hint. */
export function deviceUserAgent(userAgent: string | undefined, hint: string | undefined): string | null {
  if (!userAgent) return null;
  if (hint === 'ipad' && /Macintosh/i.test(userAgent) && !/iPad/i.test(userAgent)) {
    return `${userAgent} SyncBeatsDevice/iPad`;
  }
  return userAgent;
}

export function defaultDeviceName(ownerName: string, userAgent: string | null): string {
  const owner = ownerName?.trim() || 'My';
  const prefix = owner === 'My' ? owner : `${owner}'s`;
  if (!userAgent) return `${prefix} Device`;
  // Handle both the explicit model and desktop-Safari hint before parsing the Mac UA.
  if (isIPadUserAgent(userAgent)) return `${prefix} iPad`;
  const { device, os, browser } = new UAParser(userAgent).getResult();
  let platform = device.model || os.name || 'Device';
  if (/^(macintosh|macbook)$/i.test(platform) || (!device.model && os.name?.includes('Mac OS'))) platform = 'Mac';
  else if (!device.model && os.name?.includes('iOS')) platform = 'iPhone';
  else if (!device.model && os.name?.includes('Windows')) platform = 'Windows PC';
  else if (!device.model && os.name?.includes('Android')) platform = 'Android Phone';
  const browserSuffix = browser.name && !device.type && !['iPhone', 'Android Phone'].includes(platform)
    ? ` (${browser.name})` : '';
  return `${prefix} ${platform}${browserSuffix}`;
}

/** Only replace an automatic label, keeping names chosen by the user. */
export function correctedDeviceName(name: string, ownerName: string, previousUA: string | null, nextUA: string | null): string {
  if (!nextUA) return name;
  const generic = /^(Mac|Macintosh|iPhone|iPad|Android|Windows|Linux|Device)(\s+\d+)?$/i.test(name);
  const previousDefault = name === defaultDeviceName(ownerName, previousUA);
  // Earlier desktop-mode iPad labels sometimes survived after their stored UA changed.
  const owner = ownerName.trim() || 'My';
  const prefix = owner === 'My' ? owner : `${owner}'s`;
  const legacyApple = isIPadUserAgent(nextUA) && name.startsWith(`${prefix} `) &&
    /^(Mac|Macintosh|iPhone|iPad)(\s+\((Mobile )?Safari\))?$/i.test(name.slice(prefix.length + 1));
  return generic || previousDefault || legacyApple ? defaultDeviceName(ownerName, nextUA) : name;
}
