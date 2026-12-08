import { PrismaClient } from '@prisma/client';
import ytSearch from 'yt-search';
import { buildFeed, emptyTaste } from '../recommendations/engine';
import { loadSignals, loadTaste } from '../recommendations/store';
import { Room } from './Room';
import { RoomManager } from './RoomManager';
import { trackKey } from './RoomQueue';
import { QueueItem, QueueTrackInput } from '../types';

export interface AutoplayUserContext {
  userId: string;
  queries: { query: string; artist?: string; weight: number }[];
  dislikedArtists: Set<string>;
}

export interface AutoplaySearchCandidate {
  url: string;
  title: string;
  thumbnail?: string;
  artist?: string;
  durationSec?: number;
}

export interface RoomAutoplayDependencies {
  loadUserContext: (userId: string) => Promise<AutoplayUserContext>;
  searchTracks: (query: string) => Promise<AutoplaySearchCandidate[]>;
  random?: () => number;
}

const MAX_AUTOPLAY_RECENT = 40;
const AUTOPLAY_BATCH_SIZE = 2;

function normalizeArtistName(value: string): string {
  return value.trim().toLowerCase().replace(/\s*-\s*topic$/, '').replace(/\s+/g, ' ');
}

function cleanSeedArtist(seed?: QueueItem | null): string {
  const raw = (seed?.artist || '').trim().replace(/\s*-\s*Topic$/i, '');
  if (raw && raw.toLowerCase() !== 'unknown artist') return raw;
  const title = (seed?.title || '').trim();
  if (title.includes(' - ')) return title.split(' - ')[0].trim();
  return '';
}

function weightedPickIndex(weights: number[], rng: () => number): number {
  const total = weights.reduce((sum, w) => sum + Math.max(0.01, w), 0);
  if (total <= 0) return 0;
  let roll = rng() * total;
  for (let i = 0; i < weights.length; i++) {
    roll -= Math.max(0.01, weights[i]);
    if (roll <= 0) return i;
  }
  return weights.length - 1;
}

/**
 * Picks up to `count` recommended queries blended across all active users in a room.
 * Excludes artists explicitly disliked by any participant unless no other queries exist.
 */
export function selectBlendedQueries(
  contexts: AutoplayUserContext[],
  seedTrack?: QueueItem | null,
  count = 4,
  rng: () => number = Math.random,
): string[] {
  const globalDislikes = new Set<string>();
  for (const ctx of contexts) {
    for (const d of ctx.dislikedArtists) globalDislikes.add(d);
  }

  const perUserBuckets: { query: string; artist?: string; weight: number }[][] = contexts.map(ctx => {
    const allowed = ctx.queries.filter(q => !q.artist || !globalDislikes.has(normalizeArtistName(q.artist)));
    return (allowed.length > 0 ? allowed : ctx.queries).slice(0, 12);
  });

  // Interleave candidates across users so multi-user rooms represent everyone's tastes.
  const combined: { query: string; weight: number }[] = [];
  const seenQuery = new Set<string>();
  const maxLen = perUserBuckets.reduce((m, b) => Math.max(m, b.length), 0);
  for (let i = 0; i < maxLen; i++) {
    for (const bucket of perUserBuckets) {
      const candidate = bucket[i];
      if (!candidate) continue;
      const key = candidate.query.trim().toLowerCase();
      if (!key || seenQuery.has(key)) continue;
      seenQuery.add(key);
      combined.push({ query: candidate.query, weight: candidate.weight });
    }
  }

  const seedArtist = cleanSeedArtist(seedTrack);
  if (seedArtist && !globalDislikes.has(normalizeArtistName(seedArtist))) {
    const seedQueries = [
      `${seedArtist} similar artists songs`,
      `${seedArtist} radio mix`,
    ];
    for (const q of seedQueries) {
      const key = q.toLowerCase();
      if (!seenQuery.has(key)) {
        seenQuery.add(key);
        combined.push({ query: q, weight: combined.length === 0 ? 10 : 8 });
      }
    }
  }

  if (combined.length === 0) {
    combined.push({ query: 'top chill indie pop songs', weight: 1 });
  }

  const pool = [...combined];
  const chosen: string[] = [];
  while (chosen.length < count && pool.length > 0) {
    const idx = weightedPickIndex(pool.map(p => p.weight), rng);
    chosen.push(pool[idx].query);
    pool.splice(idx, 1);
  }
  return chosen;
}

export class RoomAutoplayService {
  private readonly inFlight = new Set<string>();
  private readonly recentByRoom = new Map<string, string[]>();
  private readonly deps: RoomAutoplayDependencies;

  constructor(private readonly roomManager: RoomManager, dbOrDeps: PrismaClient | RoomAutoplayDependencies) {
    if ('loadUserContext' in dbOrDeps) {
      this.deps = dbOrDeps;
    } else {
      const db = dbOrDeps;
      this.deps = {
        loadUserContext: (userId) => RoomAutoplayService.loadContextFromDb(db, userId),
        searchTracks: async (query) => {
          const res = await ytSearch(query);
          return (res.videos || []).slice(0, 12).map((v: any) => ({
            url: v.url,
            title: v.title,
            thumbnail: v.thumbnail,
            artist: v.author?.name,
            durationSec: typeof v.seconds === 'number' ? v.seconds : undefined,
          }));
        },
      };
    }
  }

  private static async loadContextFromDb(db: PrismaClient, userId: string): Promise<AutoplayUserContext> {
    const [taste, signals, listens] = await Promise.all([
      loadTaste(db, userId).catch(() => emptyTaste()),
      loadSignals(db, userId).catch(() => []),
      db.listenHistory.findMany({
        where: { userId },
        orderBy: { playedAt: 'desc' },
        take: 15,
      }).catch(() => []),
    ]);

    const feed = buildFeed(taste, signals);
    const dislikedArtists = new Set<string>();
    const latestFeedback = new Map<string, string>();
    for (const s of [...signals].sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime())) {
      if ((s.kind === 'LIKE' || s.kind === 'DISLIKE') && !latestFeedback.has(s.artistId)) {
        latestFeedback.set(s.artistId, s.kind);
      }
    }

    const queries: { query: string; artist?: string; weight: number }[] = [];
    for (const section of feed.sections) {
      for (const pick of section.picks) {
        if (latestFeedback.get(pick.id) === 'DISLIKE') {
          dislikedArtists.add(normalizeArtistName(pick.name));
          continue;
        }
        queries.push({ query: pick.query, artist: pick.name, weight: Math.max(1, pick.score) });
      }
    }

    // Also include recent listen history artists/titles when available (or if taste hasn't been configured).
    if (taste.useActivity || queries.length < 4) {
      for (const listen of listens) {
        const artist = (listen.artist || '').trim();
        const title = (listen.title || '').trim();
        if (artist && !dislikedArtists.has(normalizeArtistName(artist))) {
          queries.push({ query: `${artist} songs`, artist, weight: 8 });
        } else if (title) {
          queries.push({ query: title, weight: 5 });
        }
      }
    }

    return { userId, queries, dislikedArtists };
  }

  async handleNeedAutoplay(roomId: string, seedTrack?: QueueItem | null): Promise<QueueItem[]> {
    if (this.inFlight.has(roomId)) return [];
    const room = this.roomManager.get(roomId);
    if (!this.shouldRefill(room)) return [];

    this.inFlight.add(roomId);
    try {
      const snap = room!.snapshot();
      const userIds = Array.from(new Set(
        snap.participants.map(p => p.userId).filter((id): id is string => typeof id === 'string' && id.trim().length > 0),
      ));
      if (userIds.length === 0 && snap.hostId) userIds.push(snap.hostId);

      const contexts = await Promise.all(userIds.map(id => this.deps.loadUserContext(id).catch(() => ({
        userId: id,
        queries: [],
        dislikedArtists: new Set<string>(),
      }))));

      const rng = this.deps.random ?? Math.random;
      const queries = selectBlendedQueries(contexts, seedTrack ?? room!.getCurrentItem(), 4, rng);

      const existingKeys = new Set(room!.getQueue().map(item => item.key));
      const recentKeys = new Set(this.recentByRoom.get(roomId) ?? []);
      const chosen: QueueTrackInput[] = [];
      const fallback: QueueTrackInput[] = [];

      for (const query of queries) {
        if (chosen.length >= AUTOPLAY_BATCH_SIZE) break;
        let candidates: AutoplaySearchCandidate[] = [];
        try {
          candidates = await this.deps.searchTracks(query);
        } catch {
          continue;
        }
        const ordered = this.shuffleCopy(candidates, rng);
        for (const c of ordered) {
          if (chosen.length >= AUTOPLAY_BATCH_SIZE) break;
          const key = trackKey(c.url);
          if (!key || existingKeys.has(key) || recentKeys.has(key)) continue;
          const input: QueueTrackInput = {
            trackUrl: c.url,
            title: c.title,
            artist: c.artist,
            thumbnail: c.thumbnail,
            durationSec: c.durationSec,
          };
          const goodDuration = c.durationSec == null || (c.durationSec >= 45 && c.durationSec <= 720);
          if (goodDuration) {
            existingKeys.add(key);
            chosen.push(input);
          } else if (fallback.length < AUTOPLAY_BATCH_SIZE) {
            fallback.push(input);
          }
        }
      }

      const picks = chosen.length > 0 ? chosen : fallback.slice(0, AUTOPLAY_BATCH_SIZE);
      if (picks.length === 0) return [];

      // Re-validate room state after async search before mutating queue.
      const currentRoom = this.roomManager.get(roomId);
      if (!this.shouldRefill(currentRoom)) return [];

      const { added } = currentRoom!.addTracks(picks, 'autoplay', 'end');
      if (added.length > 0) {
        const recent = [...(this.recentByRoom.get(roomId) ?? []), ...added.map(a => a.key)];
        this.recentByRoom.set(roomId, recent.slice(-MAX_AUTOPLAY_RECENT));
        if (currentRoom!.consumePendingAutoplay()) {
          currentRoom!.setCurrentItem(added[0].id, true);
        }
      }
      return added;
    } finally {
      this.inFlight.delete(roomId);
    }
  }

  private shouldRefill(room: Room | undefined): boolean {
    if (!room) return false;
    if (room.getParticipantCount() === 0) return false;
    if (!room.getAutoplay() || room.getRepeatMode() !== 'off') return false;
    if (room.hasUpcoming()) return false;
    return true;
  }

  private shuffleCopy<T>(items: T[], rng: () => number): T[] {
    const copy = items.slice();
    // Keep top relevance somewhat favored while adding variety.
    for (let i = copy.length - 1; i > 0; i--) {
      const j = Math.floor(rng() * (i + 1));
      [copy[i], copy[j]] = [copy[j], copy[i]];
    }
    return copy;
  }
}
