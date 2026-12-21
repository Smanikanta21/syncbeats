import type { RequestHandler } from 'express';
import { YT_ID_PATTERN } from './youtube';

export interface AudioSource {
  url: string;
  provider: 'yt-dlp' | 'rapidapi';
}

export async function resolveFreshAudio(
  direct: () => Promise<string | null>,
  fallback: () => Promise<string | null>,
): Promise<AudioSource | null> {
  for (const [provider, resolve] of [['yt-dlp', direct], ['rapidapi', fallback]] as const) {
    try {
      const url = await resolve();
      if (url && new URL(url).protocol === 'https:') return { url, provider };
    } catch { /* Resolution failure must not prevent the alternate provider. */ }
  }
  return null;
}

/** Return metadata to browsers, or a CDN redirect to existing native clients. */
export function audioSourceHandler(
  resolve: (videoId: string, rapidOnly: boolean) => Promise<AudioSource | null>,
): RequestHandler {
  return async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    const rawId = req.query['videoId'];
    const videoId = typeof rawId === 'string' ? rawId.replace(/^youtube:/, '') : '';
    if (!new RegExp(`^${YT_ID_PATTERN}$`).test(videoId)) {
      res.status(400).json({ error: 'A valid YouTube video ID is required.' });
      return;
    }
    try {
      const source = await resolve(videoId, req.query['provider'] === 'rapidapi');
      if (!source || new URL(source.url).protocol !== 'https:') {
        res.status(502).json({ error: 'No playable CDN URL is available for this song.' });
        return;
      }
      if (req.query['format'] === 'json') res.json(source);
      else res.redirect(302, source.url);
    } catch {
      res.status(502).json({ error: 'Could not resolve this song. Please try again.' });
    }
  };
}
