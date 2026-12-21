import ytSearch from 'yt-search';

// yt-search doesn't accept AbortSignal. Keep counting timed-out work until the
// actual call settles so a slow provider cannot build an unbounded backlog.
export function boundedSearch<T>(load: (term: string) => Promise<T>, limit = 12, timeoutMs = 8000) {
  const active = new Map<string, Promise<T>>();
  return (term: string): Promise<T> => {
    const existing = active.get(term);
    if (existing) return existing;
    if (active.size >= limit) return Promise.reject(new Error('Search provider busy'));
    const response = new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('Search provider timed out')), timeoutMs);
      Promise.resolve().then(() => load(term)).then(resolve, reject).finally(() => {
        clearTimeout(timer);
        active.delete(term);
      });
    });
    active.set(term, response);
    return response;
  };
}

export const searchVideos = boundedSearch(async term => (await ytSearch(term)).videos.slice(0, 10));
