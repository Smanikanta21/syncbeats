import { ytId } from './youtube';
import { CdnResolveError, fetchCdnSource } from './cdnSource';

export const streamCatalog = process.env.NEXT_PUBLIC_CATALOG_PLAYBACK !== 'buffered';

export function isStreamTrack(url?: string | null): boolean {
  return streamCatalog && !!ytId(url);
}

export type StreamPhase = 'connecting' | 'buffering' | 'retrying';

interface StreamEvents {
  ready: () => void;
  duration: (seconds: number) => void;
  buffering: (loading: boolean) => void;
  phase: (phase: StreamPhase) => void;
  failed: (message: string, cooldownMs: number) => void;
}

const STARTUP_MS = 9500; // One budget across resolver requests and retry delays.
const NEGATIVE_CACHE_MS = 15_000; // catalogAudio.remember caches unavailable links and timeouts.

/** Resolve metadata separately so HTTP errors and CDN media errors have distinct recovery paths. */
export function attachCatalogStream(
  media: HTMLAudioElement, base: string, roomId: string, videoId: string, events: StreamEvents,
  options: { fetcher?: typeof fetch; refresh?: boolean } = {},
): () => void {
  const resolver = base + '/rooms/' + encodeURIComponent(roomId) +
    '/yt-resolve?videoId=' + encodeURIComponent(videoId) + '&format=json';
  const controller = new AbortController();
  const started = performance.now();
  let ready = false;
  let retried = false;
  let attached = false;
  let closed = false;
  let deadline: ReturnType<typeof setTimeout> | undefined;
  let mediaLimit: ReturnType<typeof setTimeout> | undefined;
  let spinner: ReturnType<typeof setTimeout> | undefined;
  let retry: ReturnType<typeof setTimeout> | undefined;

  function clearWait() {
    clearTimeout(deadline);
    clearTimeout(spinner);
    clearTimeout(mediaLimit);
    deadline = spinner = mediaLimit = undefined;
  }

  function release() {
    if (closed) return;
    closed = true;
    controller.abort();
    clearWait();
    clearTimeout(retry);
    for (const [type, listener] of Object.entries(listeners)) media.removeEventListener(type, listener);
    media.pause();
    media.removeAttribute('src');
    media.load();
  }

  function fail(message: string, cooldownMs = 0) {
    if (closed) return;
    release();
    events.failed(message, cooldownMs);
  }

  function recover(delay: number, message: string) {
    if (closed || retry !== undefined) return;
    if (ready || retried || performance.now() - started + delay + 1500 >= STARTUP_MS) {
      fail(message, delay);
      return;
    }
    attached = false;
    clearWait();
    deadline = setTimeout(() => fail('Stream took too long'), STARTUP_MS - (performance.now() - started));
    retried = true;
    events.phase('retrying');
    retry = setTimeout(() => {
      retry = undefined;
      void load();
    }, delay);
  }

  function mediaProgress() {
    if (!attached || ready || closed) return;
    clearTimeout(deadline);
    deadline = setTimeout(() => fail('Stream stalled'), 10_000);
  }

  function mediaError() {
    // The resolver suppresses refreshes for three seconds after issuing a URL.
    if (attached) recover(3100, 'Stream interrupted');
  }

  function waiting() {
    if (closed || !attached || !ready || deadline !== undefined) return;
    spinner = setTimeout(() => {
      events.phase('buffering');
      events.buffering(true);
    }, 120);
    deadline = setTimeout(() => fail('Stream stalled'), 15_000);
  }

  function duration() {
    if (attached && !closed && Number.isFinite(media.duration) && media.duration > 0) events.duration(media.duration);
  }

  function playable() {
    if (closed || !attached || media.readyState < 3) return;
    clearWait();
    duration();
    events.buffering(false);
    if (!ready) {
      ready = true;
      events.ready();
    }
  }

  async function load() {
    try {
      const source = await fetchCdnSource(resolver + (retried || options.refresh ? '&refresh=1' : ''), {
        signal: controller.signal, fetcher: options.fetcher,
      });
      if (closed) return;
      // A slow resolver must not consume all the CDN's time to reach canplay.
      // Late clients join the shared epoch without holding up ready listeners.
      mediaLimit = setTimeout(() => fail('Stream took too long'), 30_000);
      events.phase('buffering');
      media.crossOrigin = 'anonymous';
      media.preload = 'auto';
      media.loop = false;
      attached = true;
      mediaProgress();
      media.src = source.url;
      media.load();
    } catch (error) {
      if (closed) return;
      if (error instanceof CdnResolveError) {
        const { status, retryAfterMs } = error;
        if (status === 429) return fail('Too many requests', retryAfterMs || 60_000);
        if (error.fromResolver && (status === 502 || status === 504)) {
          return fail(status === 504 ? 'Source timed out' : 'Track unavailable', retryAfterMs || NEGATIVE_CACHE_MS);
        }
        if (status >= 400 && status < 500) return fail('Check your room connection');
        if (retryAfterMs) return recover(retryAfterMs, 'Music service busy');
      }
      recover(850, 'Couldn’t connect');
    }
  }

  const listeners = {
    progress: mediaProgress, canplay: playable, playing: playable, durationchange: duration, error: mediaError,
    waiting, seeking: waiting, seeked: playable,
  };
  for (const [type, listener] of Object.entries(listeners)) media.addEventListener(type, listener);
  media.pause();
  media.removeAttribute('src');
  events.phase('connecting');
  events.buffering(true);
  deadline = setTimeout(() => fail('Stream took too long'), STARTUP_MS);
  void load();
  return release;
}
