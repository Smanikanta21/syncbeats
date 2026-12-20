let cleanup: Promise<void> | null = null;

/** Retire only the old audio database/cached songs; auth and preferences remain. */
export function clearLegacyAudioStorage(): Promise<void> {
  if (cleanup) return cleanup;
  cleanup = (async () => {
    if (typeof indexedDB !== 'undefined') {
      await new Promise<void>(resolve => {
        const done = () => { clearTimeout(timer); resolve(); };
        const timer = setTimeout(resolve, 2000);
        try {
          const request = indexedDB.deleteDatabase('SyncBeatsDB');
          request.onsuccess = done;
          request.onerror = done;
          request.onblocked = done; // another old tab must close; never block playback
        } catch { done(); }
      });
    }
    if (typeof caches === 'undefined') return;
    for (const name of await caches.keys()) {
      if (name === 'static-audio-assets') { await caches.delete(name); continue; }
      const cache = await caches.open(name);
      for (const request of await cache.keys()) {
        const url = new URL(request.url);
        const ownAudioRoute = /\/(?:api\/)?files\//.test(url.pathname) ||
          /\/rooms\/[^/]+\/yt-(?:proxy|resolve)$/.test(url.pathname) ||
          url.pathname.endsWith('/search/youtube/download');
        const knownMediaCache = ['cross-origin', 'apis', 'others'].includes(name);
        const response = knownMediaCache ? await cache.match(request) : undefined;
        const audioContent = /^audio\//i.test(response?.headers.get('content-type') ?? '') ||
          /\.(?:mp3|m4a|aac|wav|ogg|opus)$/i.test(url.pathname);
        if (ownAudioRoute || (knownMediaCache && audioContent)) await cache.delete(request);
      }
    }
  })().catch(() => {}).finally(() => { cleanup = null; });
  return cleanup;
}
