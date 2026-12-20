import { Router } from 'express';
import { requireAuth } from '../auth/authMiddleware';
import { buildFeed } from '../recommendations/engine';
import { loadTaste, loadSignals } from '../recommendations/store';
import { searchVideos } from '../services/videoSearch';
import prisma from '../db/prisma';
import { audioSourceHandler, resolveFreshAudio } from '../utils/audioResolve';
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

export function findYtDlpPath(): string {
  const path = require('path');
  const fs = require('fs');
  const paths = [
    '/opt/homebrew/bin/yt-dlp',
    path.resolve(process.cwd(), 'node_modules/youtube-dl-exec/bin/yt-dlp'),
    path.resolve(__dirname, '../../yt-dlp'),
    path.resolve(__dirname, '../../bin/yt-dlp'),
    path.resolve(process.cwd(), 'bin/yt-dlp'),
    path.resolve(process.cwd(), 'yt-dlp'),
    path.resolve(process.cwd(), 'dev/syncbeats-server/yt-dlp'),
    'yt-dlp'
  ];
  for (const p of paths) {
    if (fs.existsSync(p)) return p;
  }
  return 'yt-dlp';
}

let ytDlpIpv6Unavailable = false;
let ytDlpCooldownUntil = 0;
const YT_DLP_FAILURE_COOLDOWN_MS = 120_000;

function hasRapidApiKeys(): boolean {
  const keysStr = process.env.RAPID_API_KEYS || process.env.RAPID_API_KEY;
  return Boolean(keysStr && keysStr.split(',').some(k => k.trim()));
}

export async function resolveYoutubeAudioDirectUrl(youtubeId: string, ytDlpPath: string, attemptTimeoutMs = 4000, allowLegacyFallbacks = true): Promise<string | null> {
  const watchUrl = `https://www.youtube.com/watch?v=${youtubeId}`;
  const { spawn } = require('child_process');

  const attempt = (useIpv6: boolean, extraArgs: string[]): Promise<string | null> => {
    return new Promise((resolve) => {
      const args = [
        ...(useIpv6 ? ['-6'] : []),
        '--extractor-args', 'youtube:player_client=mweb,ios,android',
        '--js-runtimes', 'node',
        '-g',
        '--no-warnings',
        // m4a/AAC, not Opus: AVAudioEngine (Swift app) and Safari can't decode Opus-in-webm.
        '-f', 'bestaudio[ext=m4a]',
        ...extraArgs,
        watchUrl
      ];
      const child = spawn(ytDlpPath, args);
      const deadline = setTimeout(() => {
        try { child.kill('SIGKILL'); } catch {}
        resolve(null);
      }, attemptTimeoutMs);
      let stdout = '';
      let stderr = '';

      child.stdout.on('data', (d: any) => { stdout += d.toString(); });
      child.stderr.on('data', (d: any) => { stderr += d.toString(); });

      child.on('close', (code: number) => {
        clearTimeout(deadline);
        const lines = stdout.split('\n').map(l => l.trim()).filter(l => /^https?:\/\//.test(l));
        if (code === 0 && lines.length > 0) {
          resolve(lines[0]);
        } else {
          if (stderr.trim()) {
            const snippet = stderr.trim().slice(0, 150);
            if (useIpv6 && /Network is unreachable|Errno 101|ENETUNREACH/i.test(stderr)) {
              ytDlpIpv6Unavailable = true;
            }
            console.warn(`[Search] yt-dlp attempt failed (IPv6:${useIpv6} ${extraArgs.join(' ')}): ${snippet}`);
          }
          resolve(null);
        }
      });
      child.on('error', (err: any) => {
        clearTimeout(deadline);
        console.error(`[Search] yt-dlp spawn error:`, err);
        resolve(null);
      });
    });
  };

  // Tier 1: IPv4 — CDN URL is IPv4-bound, matches Node.js proxy fetch (no IPv4/IPv6 403 mismatch)
  let url = await attempt(false, []);
  if (url) return url;

  // Tier 2: IPv6 fallback — useful on bot-checked IPs unless Docker/host has no IPv6 route
  if (!ytDlpIpv6Unavailable) {
    url = await attempt(true, []);
    if (url) return url;
  }
  if (!allowLegacyFallbacks) return null;

  // Tier 3: play-dl fallback engine
  try {
    const play = require('play-dl');
    const stream = await play.stream(watchUrl, { quality: 2 });
    if (stream && stream.url) {
      console.log(`[Search] Fallback play-dl resolved URL for ${youtubeId}`);
      return stream.url;
    }
  } catch (playErr) {
    // ignore
  }

  // Tier 4: @distube/ytdl-core fallback engine
  try {
    const ytdl = require('@distube/ytdl-core');
    const info = await ytdl.getInfo(youtubeId);
    const format = ytdl.chooseFormat(info.formats, { filter: 'audioonly' });
    if (format?.url) {
      console.log(`[Search] Fallback ytdl-core resolved URL for ${youtubeId}`);
      return format.url;
    }
  } catch (ytdlErr) {
    // ignore
  }

  return null;
}

/** Resolve a fresh external URL without downloading or caching audio. */
export async function resolveYoutubeAudioSource(videoId: string, rapidOnly = false) {
  const tryYtDlp = async () => {
    const url = await resolveYoutubeAudioDirectUrl(videoId, findYtDlpPath(), 3000, false);
    if (url) {
      ytDlpCooldownUntil = 0;
    } else if (hasRapidApiKeys()) {
      ytDlpCooldownUntil = Date.now() + YT_DLP_FAILURE_COOLDOWN_MS;
    }
    return url;
  };
  const tryRapid = () => getRapidApiUrl(videoId, AbortSignal.timeout(8_000));

  if (rapidOnly) {
    return resolveFreshAudio(() => Promise.resolve(null), tryRapid);
  }
  // When yt-dlp recently timed out or failed on this host and RapidAPI is configured,
  // try RapidAPI first instead of blocking every track for 3s+ (falling back to yt-dlp if RapidAPI fails).
  if (hasRapidApiKeys() && Date.now() < ytDlpCooldownUntil) {
    const rapid = await tryRapid();
    if (rapid) {
      try {
        if (new URL(rapid).protocol === 'https:') return { url: rapid, provider: 'rapidapi' as const };
      } catch {}
    }
    return resolveFreshAudio(tryYtDlp, () => Promise.resolve(null));
  }
  return resolveFreshAudio(tryYtDlp, tryRapid);
}

const exhaustedRapidKeys = new Set<string>();

export async function getRapidApiUrl(videoId: string, signal?: AbortSignal): Promise<string | null> {
  const keysStr = process.env.RAPID_API_KEYS || process.env.RAPID_API_KEY;
  if (!keysStr) return null;

  const keys = keysStr.split(',').map(k => k.trim()).filter(Boolean);
  let activeKeys = keys.filter(k => !exhaustedRapidKeys.has(k));
  if (activeKeys.length === 0) {
    exhaustedRapidKeys.clear();
    activeKeys = keys;
  }

  const shuffledKeys = [...activeKeys].sort(() => 0.5 - Math.random());

  for (const key of shuffledKeys) {
    if (signal?.aborted) return null;
    try {
      for (let poll = 0; poll < 3; poll++) {
        if (signal?.aborted) return null;
        const apiRes = await fetch(`https://youtube-mp36.p.rapidapi.com/dl?id=${videoId}`, {
          method: 'GET',
          signal,
          headers: {
            'x-rapidapi-key': key,
            'x-rapidapi-host': 'youtube-mp36.p.rapidapi.com'
          }
        });

        if (apiRes.status === 429 || apiRes.status === 403) {
          exhaustedRapidKeys.add(key);
          break;
        }

        if (!apiRes.ok) break;

        const data = (await apiRes.json()) as { link?: string; status?: string };
        if (data.link) {
          console.log('[AudioResolve] RapidAPI link resolved');
          return data.link;
        } else if (data.status === 'processing') {
          await new Promise(r => setTimeout(r, 1200));
        } else {
          break;
        }
      }
    } catch (err: any) {
      if (err?.name !== 'AbortError') {
        console.warn(`[AudioResolve] RapidAPI key evaluation error:`, err?.message || err);
      }
    }
  }
  return null;
}
