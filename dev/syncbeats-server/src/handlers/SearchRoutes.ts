import { Router } from 'express';
import { requireAuth } from '../auth/authMiddleware';
import { buildFeed } from '../recommendations/engine';
import { loadTaste, loadSignals } from '../recommendations/store';
import { searchVideos } from '../services/videoSearch';
import prisma from '../db/prisma';
import { resolveYoutubeAudioSource } from '../services/catalogAudio';
import { audioSourceHandler } from '../utils/audioResolve';
import { YT_ID_PATTERN } from '../utils/youtube';
import { catalogCache, CatalogBusy, searchTerm } from '../services/catalogSearch';
import { catalogLimiter, searchLimiter, audioResolveLimiter } from '../middleware/rateLimiter';

const searchCatalog = catalogCache(async query => {
  const songs = await prisma.song.findMany({
    where: {
      OR: [
        { title: { contains: query, mode: 'insensitive' } },
        { artist: { contains: query, mode: 'insensitive' } },
      ],
      youtubeId: { not: null },
    },
    select: { youtubeId: true, title: true, artist: true, youtubeThumbnail: true, albumArt: true, duration: true },
    take: 10,
  });
  return songs.map(s => ({
    url: `youtube:${s.youtubeId}`,
    type: 'spotify-db',
    title: s.title,
    thumbnail: s.youtubeThumbnail || s.albumArt || '',
    uploaderName: s.artist,
    duration: s.duration || 0,
  }));
});

export function createSearchRoutes(): Router {
  const router = Router();

  router.get('/songs', catalogLimiter, async (req, res) => {
    try {
      const query = searchTerm(req.query.q);
      if (!query) {
        res.status(400).json({ error: 'Enter a search of 1 to 200 characters.' });
        return;
      }
      const start = performance.now();
      const { rows: results, status } = await searchCatalog(query);
      res.setHeader('Cache-Control', 'no-store');
      res.setHeader('Server-Timing', `catalog;dur=${(performance.now() - start).toFixed(2)};desc="${status}"`);
      res.json({ results });
    } catch (err) {
      if (err instanceof CatalogBusy) {
        res.status(503).json({ error: 'Catalog busy. Please try again shortly.' });
        return;
      }
      console.error('[Search] Local song search failed:', err);
      res.status(500).json({ error: 'Failed to perform local search' });
    }
  });

  // Image CORS proxy for album art color extraction
  router.get('/proxy-image', async (req, res) => {
    try {
      const imageUrl = req.query.url as string;
      if (!imageUrl || !imageUrl.startsWith('http')) {
        res.status(400).send('Invalid image URL');
        return;
      }

      const response = await fetch(imageUrl);
      if (!response.ok) {
        res.status(response.status).send('Failed to fetch image');
        return;
      }

      const contentType = response.headers.get('content-type') || 'image/jpeg';
      res.setHeader('Content-Type', contentType);
      res.setHeader('Cache-Control', 'public, max-age=86400');
      res.setHeader('Access-Control-Allow-Origin', '*');

      const arrayBuffer = await response.arrayBuffer();
      res.send(Buffer.from(arrayBuffer));
    } catch (err) {
      res.status(500).send('Proxy error');
    }
  });

  // Deprecated discovery endpoint: authenticated interests, never a provider feed.
  router.get('/recommendations', requireAuth, async (req, res) => {
    try {
      const userId = req.user!.sub;
      const profile = await loadTaste(prisma, userId);
      const events = await loadSignals(prisma, userId);
      res.setHeader('Cache-Control', 'private, no-store');
      res.json(buildFeed(profile, events));
    } catch { res.status(503).json({ error: 'Suggestions are temporarily unavailable. Please try again.' }); }
  });

  router.get('/youtube', searchLimiter, async (req, res) => {
    try {
      const query = req.query.q;
      if (typeof query !== 'string' || !query.trim() || query.length > 200) {
        res.status(400).json({ error: 'Query parameter "q" is required' });
        return;
      }

      const videos = (await searchVideos(query.trim())).map(v => ({
        id: v.videoId,
        title: v.title,
        artist: v.author.name,
        thumbnail: v.thumbnail,
        duration: v.timestamp
      }));

      res.json({ results: videos });
    } catch (err) {
      console.error('[Search] YouTube search failed:', err);
      res.status(500).json({ error: 'Failed to perform search' });
    }
  });

  // Compatibility URL: resolve metadata or redirect; never download audio here.
  router.get('/youtube/download', audioResolveLimiter, audioSourceHandler(resolveYoutubeAudioSource));

  return router;
}

export function extractYoutubeIdOrSongId(input: string): string {
  if (!input) return '';
  let raw = decodeURIComponent(input).trim();

  // 1. If it contains a youtube watch URL
  if (raw.includes('youtube.com/watch')) {
    try {
      const u = new URL(raw.startsWith('http') ? raw : `https://${raw}`);
      const v = u.searchParams.get('v');
      if (v) {
        const m = v.match(new RegExp(`^(${YT_ID_PATTERN})`));
        return m ? m[1] : v;
      }
    } catch (e) {}
  } else if (raw.includes('youtu.be/')) {
    const parts = raw.split('youtu.be/');
    if (parts[1]) {
      const idPart = parts[1].split('/')[0].split('?')[0];
      const m = idPart.match(new RegExp(`^(${YT_ID_PATTERN})`));
      if (m) return m[1];
      return idPart;
    }
  }

  // 2. Strip prefixes
  const prefixes = ['youtube:', 'spotify-lazy:', 'ws-p2p:yt:', 'ws-p2p:'];
  for (const prefix of prefixes) {
    if (raw.startsWith(prefix)) {
      raw = raw.slice(prefix.length);
      break;
    }
  }

  // 3. Check if it matches a 11-character YouTube ID optionally followed by _TIMESTAMP
  const ytIdMatch = raw.match(new RegExp(`^(${YT_ID_PATTERN})(?:_\\d+)?$`));
  if (ytIdMatch && ytIdMatch[1]) {
    return ytIdMatch[1];
  }

  // Fallback: strip timestamp if present
  let cleaned = raw.split('?')[0].split('&')[0];
  const timestampMatch = cleaned.match(/^(.+)(?:_\d{9,})$/);
  if (timestampMatch && timestampMatch[1]) {
    cleaned = timestampMatch[1];
  }

  return cleaned.trim();
}
