import type { RequestHandler } from 'express';
import { ResolverBusy, ResolverTimeout, type resolveYoutubeAudioSource } from '../services/catalogAudio';
import { YT_ID_RE } from './youtube';

/** All compatibility routes share one resolver and expose no provider credentials. */
export function audioSourceHandler(resolve: typeof resolveYoutubeAudioSource): RequestHandler {
  return async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    const raw = req.query.videoId;
    const id = typeof raw === 'string' ? raw.replace(/^youtube:/, '') : '';
    if (!YT_ID_RE.test(id)) {
      res.status(400).json({ error: 'A valid YouTube video ID is required.' });
      return;
    }
    const start = performance.now();
    const client = new AbortController();
    const close = () => client.abort();
    if (res.destroyed) return;
    res.once('close', close);
    let cache = 'uncached';
    try {
      const source = await resolve(id, req.query.refresh === '1', client.signal, state => { cache = state; });
      if (res.destroyed) return;
      res.append('Server-Timing', 'resolve;dur=' + (performance.now() - start).toFixed(1) + ';desc="' + cache + '"');
      if (!source || !source.url.startsWith('https://')) {
        res.status(502).json({ error: 'No playable CDN URL is available for this song.' });
        return;
      }
      if (req.query.format === 'json') res.json(source);
      else res.redirect(302, source.url);
    } catch (error) {
      if (res.destroyed || client.signal.aborted) return;
      const status = error instanceof ResolverBusy ? 503 : error instanceof ResolverTimeout ? 504 : 502;
      if (status === 503) res.setHeader('Retry-After', '5');
      res.status(status).json({ error: 'Audio temporarily unavailable. Retry or skip this track.' });
    } finally {
      res.off('close', close);
      console.info('[AudioResolve]', cache, res.destroyed ? 'closed' : res.statusCode, Math.round(performance.now() - start) + 'ms');
    }
  };
}
