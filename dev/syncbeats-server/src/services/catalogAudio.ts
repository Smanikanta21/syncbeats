import { setTimeout as sleep } from 'node:timers/promises';
import { YT_ID_RE } from '../utils/youtube';

export type AudioSource = { provider: 'rapidapi'; url: string };
export class ResolverBusy extends Error {}
export class ResolverTimeout extends Error {}

type Lookup = (videoId: string, signal: AbortSignal) => Promise<string | null>;
type Entry = { source: AudioSource | null; expires: number; refreshAfter: number };
type Job = { controller: AbortController; promise: Promise<AudioSource | null>; clients: number };

/** Keep keys on the server, never follow an upstream redirect with provider headers. */
export function rapidLookup(keys: string[], request = fetch, now = Date.now): Lookup {
  const blocked = new Map<string, number>();
  const host = 'youtube-mp36.p.rapidapi.com';
  let unavailableUntil = 0;
  let failures = 0;
  return async (id, signal) => {
    if (now() < unavailableUntil) throw new ResolverBusy();
    for (const key of keys) {
      if ((blocked.get(key) ?? 0) > now()) continue;
      try {
        for (let poll = 0; poll < 3; poll++) {
          signal.throwIfAborted();
          const response = await request('https://' + host + '/dl?id=' + encodeURIComponent(id), {
            signal, redirect: 'error',
            headers: { 'x-rapidapi-key': key, 'x-rapidapi-host': host },
          });
          if (!response.ok) {
            await response.body?.cancel();
            if ([401, 403, 429].includes(response.status)) {
              const retry = Number(response.headers.get('retry-after'));
              blocked.set(key, now() + Math.max(60, Number.isFinite(retry) ? retry : 0) * 1000);
              break;
            }
            if (response.status >= 500) throw new Error('Provider unavailable');
            return null;
          }
          const data = await response.json() as { link?: string; status?: string };
          failures = 0;
          if (typeof data.link === 'string' && data.link) return data.link;
          if (data.status !== 'processing' || poll === 2) return null;
          await sleep(700 * (poll + 1), undefined, { signal });
        }
      } catch (error) {
        if (signal.aborted && !(signal.reason instanceof ResolverTimeout)) throw error;
        if (++failures >= 3) {
          unavailableUntil = now() + 60_000;
          failures = 0;
        }
        throw new ResolverBusy();
      }
    }
    throw new ResolverBusy();
  };
}

/** One request per video per server. Cache links only, never the media. */
export function catalogAudio(lookup: Lookup, { now = Date.now, deadlineMs = 7000, limit = 4, capacity = 256 } = {}) {
  const cache = new Map<string, Entry>();
  const running = new Map<string, Job>();

  function remember(id: string, source: AudioSource | null) {
    cache.delete(id);
    if (cache.size >= capacity) cache.delete(cache.keys().next().value!);
    const time = now();
    let expires = time + (source ? 30_000 : 15_000);
    if (source) {
      const params = new URL(source.url).searchParams;
      for (const param of ['expire', 'expires', 'exp']) {
        const value = params.get(param);
        if (value && /^\d{10}$/.test(value)) expires = Math.min(expires, Number(value) * 1000 - 5000);
      }
    }
    if (expires <= time) {
      source = null;
      expires = time + 15_000;
    }
    cache.set(id, { source, expires, refreshAfter: time + 3000 });
    return source;
  }

  function start(id: string): Job {
    if (running.size >= limit) throw new ResolverBusy();
    const controller = new AbortController();
    const { signal } = controller;
    const timer = setTimeout(() => controller.abort(new ResolverTimeout()), deadlineMs);
    const aborted = new Promise<never>((_, reject) => {
      signal.addEventListener('abort', () => reject(signal.reason), { once: true });
    });
    const promise = Promise.race([Promise.resolve().then(() => lookup(id, signal)), aborted])
      .then(link => {
        signal.throwIfAborted();
        let source: AudioSource | null = null;
        if (link && URL.canParse(link)) {
          const url = new URL(link);
          if (url.protocol === 'https:' && !url.username && !url.password) {
            source = { provider: 'rapidapi', url: url.href };
          }
        }
        return remember(id, source);
      }).catch(error => {
        if (error instanceof ResolverTimeout) remember(id, null);
        throw error;
      }).finally(() => {
        clearTimeout(timer);
        if (running.get(id)?.controller === controller) running.delete(id);
      });
    const job = { controller, promise, clients: 0 };
    running.set(id, job);
    return job;
  }

  return async (id: string, refresh: boolean, signal: AbortSignal, report?: (state: string) => void) => {
    signal.throwIfAborted();
    if (!YT_ID_RE.test(id)) return null;
    const hit = cache.get(id);
    if (hit && hit.expires > now() && (!hit.source || !refresh || now() < hit.refreshAfter)) {
      report?.(hit.source ? 'hit' : 'negative');
      return hit.source;
    }
    cache.delete(id);
    const current = running.get(id);
    const job = current ?? start(id);
    report?.(current ? 'shared' : 'miss');
    job.clients++;
    let attached = true;
    const detach = () => {
      if (!attached) return;
      attached = false;
      if (--job.clients === 0 && running.get(id) === job) {
        running.delete(id);
        job.controller.abort();
      }
    };
    signal.addEventListener('abort', detach, { once: true });
    try {
      const result = await job.promise;
      signal.throwIfAborted();
      return result;
    } finally {
      signal.removeEventListener('abort', detach);
      detach();
    }
  };
}

const keys = (process.env.RAPID_API_KEYS || process.env.RAPID_API_KEY || '').split(',').map(k => k.trim()).filter(Boolean);
export const resolveYoutubeAudioSource = catalogAudio(rapidLookup([...new Set(keys)]));
