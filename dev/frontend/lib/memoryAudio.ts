import { trackCacheKey } from './trackIdentity';
import { clearLegacyAudioStorage } from './retireAudioStorage';

/** Compressed current/next tracks only; decoded audio belongs to the player. */
export class MemoryAudioCache {
  private tracks = new Map<string, Blob>();
  constructor(private readonly maxEntries = 2, private readonly maxBytes = 64 * 1024 * 1024) {}
  get(key: string): Blob | null {
    key = trackCacheKey(key);
    const value = this.tracks.get(key);
    if (!value) return null;
    this.tracks.delete(key);
    this.tracks.set(key, value);
    return value;
  }
  put(key: string, blob: Blob): boolean {
    if (!blob.size || blob.size > this.maxBytes) return false;
    key = trackCacheKey(key);
    this.tracks.delete(key);
    this.tracks.set(key, blob);
    while (this.tracks.size > this.maxEntries || this.bytes > this.maxBytes) {
      this.tracks.delete(this.tracks.keys().next().value!);
    }
    return this.tracks.has(key);
  }
  remove(key: string): void { this.tracks.delete(trackCacheKey(key)); }
  clear(): void { this.tracks.clear(); }
  get bytes(): number { return [...this.tracks.values()].reduce((total, blob) => total + blob.size, 0); }
  get size(): number { return this.tracks.size; }
}

const audio = new MemoryAudioCache();
// Original user-selected File references, not copied/saved files. They are lost
// when this tab closes; retaining them lets a queued local file be shared later.
const localFiles = new Map<string, Blob>();
export async function rememberLocalFile(key: string, file: Blob): Promise<boolean> {
  localFiles.set(trackCacheKey(key), file);
  return true;
}
export async function getTrack(key: string): Promise<Blob | null> {
  return localFiles.get(trackCacheKey(key)) ?? audio.get(key);
}
export async function saveTrack(key: string, blob: Blob, _title?: string): Promise<boolean> {
  void _title;
  return audio.put(key, blob);
}
export async function removeTrack(key: string): Promise<void> {
  audio.remove(key);
  localFiles.delete(trackCacheKey(key));
}
export function clearMemoryAudio(): void { audio.clear(); localFiles.clear(); }
export const cacheYouTubeTrack = saveTrack;
export const getCachedYouTubeTrack = getTrack;

if (typeof window !== 'undefined') void clearLegacyAudioStorage();
