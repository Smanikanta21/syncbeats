import { ytId } from './youtube';

// Set NEXT_PUBLIC_CATALOG_PLAYBACK=buffered at build time to restore full-track playback.
export const streamCatalog = process.env.NEXT_PUBLIC_CATALOG_PLAYBACK !== 'buffered';

export function isStreamTrack(url?: string | null): boolean {
  return streamCatalog && !!ytId(url);
}

interface StreamEvents {
  ready: () => void;
  duration: (seconds: number) => void;
  buffering: (loading: boolean) => void;
  failed: (message: string) => void;
}

/**
 * The media element follows the resolver's 302 to the provider CDN. This works
 * with both server versions, avoids forwarding a bearer token and lets the
 * browser issue range requests without materialising a Blob in JS.
 */
export function attachCatalogStream(
  media: HTMLAudioElement, base: string, roomId: string, videoId: string, events: StreamEvents,
): () => void {
  const resolver = base + '/rooms/' + encodeURIComponent(roomId) +
    '/yt-resolve?videoId=' + encodeURIComponent(videoId);
  const started = performance.now();
  let ready = false;
  let refreshed = false;
  let closed = false;
  let deadline: ReturnType<typeof setTimeout> | undefined;
  let spinner: ReturnType<typeof setTimeout> | undefined;

  function clearWait() {
    clearTimeout(deadline);
    clearTimeout(spinner);
    deadline = undefined;
    spinner = undefined;
  }

  function release() {
    if (closed) return;
    closed = true;
    clearWait();
    for (const [type, listener] of Object.entries(listeners)) media.removeEventListener(type, listener);
    media.pause();
    media.removeAttribute('src');
    media.load();
  }

  function fail() {
    if (closed) return;
    if (!ready && !refreshed && performance.now() - started < 5000) {
      refreshed = true;
      load();
      return;
    }
    release();
    events.failed('Could not play this stream. Retry or skip this track.');
  }

  function waiting() {
    if (closed || deadline !== undefined) return;
    // A buffered sync seek can fire waiting and canplay just milliseconds apart.
    if (ready) spinner = setTimeout(() => events.buffering(true), 120);
    else events.buffering(true);
    deadline = setTimeout(fail, ready ? 15_000 : Math.max(0, 9500 - (performance.now() - started)));
  }

  function duration() {
    if (!closed && Number.isFinite(media.duration) && media.duration > 0) events.duration(media.duration);
  }

  function playable() {
    if (closed || media.readyState < 3) return;
    clearWait();
    duration();
    events.buffering(false);
    if (!ready) {
      ready = true;
      events.ready();
    }
  }

  function load() {
    clearWait();
    waiting();
    media.pause();
    media.loop = false;
    media.crossOrigin = 'anonymous';
    media.preload = 'auto';
    media.src = resolver + (refreshed ? '&refresh=1' : '');
    media.load();
  }

  const listeners = {
    canplay: playable, playing: playable, durationchange: duration, error: fail,
    waiting, seeking: waiting, seeked: playable,
  };
  for (const [type, listener] of Object.entries(listeners)) media.addEventListener(type, listener);
  load();
  return release;
}
