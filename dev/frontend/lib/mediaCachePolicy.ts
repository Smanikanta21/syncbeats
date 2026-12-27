/** Self-contained: Workbox serializes this callback into the service worker. */
export function bypassAudioCache({ request, url }: {
  request: Pick<Request, 'destination'> & Partial<Pick<Request, 'cache'>>;
  url: URL;
}): boolean {
  return /^\/test(?:\/|$)/.test(url.pathname) || request.destination === 'audio' || request.cache === 'no-store' ||
    /\/rooms\/[^/]+\/yt-(?:resolve|proxy)$/.test(url.pathname) ||
    url.pathname.endsWith('/search/youtube/download');
}
