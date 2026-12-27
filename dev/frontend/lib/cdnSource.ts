export interface CdnAudioSource {
  url: string;
  provider: 'yt-dlp' | 'rapidapi';
}

export class CdnResolveError extends Error {
  constructor(readonly status: number, readonly retryAfterMs: number, readonly fromResolver: boolean) {
    super('Could not resolve this song (' + status + ')');
  }
}

/** Fetch only URL metadata. The media element owns every subsequent audio request. */
export async function fetchCdnSource(
  apiUrl: string,
  options: {
    signal?: AbortSignal;
    headers?: HeadersInit;
    fetcher?: (url: string, init: RequestInit) => Promise<Response>;
  } = {},
): Promise<CdnAudioSource> {
  const response = await (options.fetcher ?? fetch)(apiUrl, {
    signal: options.signal, headers: options.headers, cache: 'no-store', redirect: 'error',
  });
  if (!response.ok) {
    const seconds = Number(response.headers?.get('retry-after'));
    const retryAfterMs = Number.isFinite(seconds) && seconds > 0 ? seconds * 1000 : 0;
    // A gateway's HTML 502 has no cached negative lookup behind it.
    const fromResolver = response.headers?.get('content-type')?.includes('application/json') ?? false;
    throw new CdnResolveError(response.status, retryAfterMs, fromResolver);
  }
  const source = await response.json() as Partial<CdnAudioSource>;
  if (typeof source.url !== 'string' || new URL(source.url).protocol !== 'https:' ||
      (source.provider !== 'yt-dlp' && source.provider !== 'rapidapi')) {
    throw new Error('The song resolver did not return a valid CDN URL');
  }
  if (options.signal?.aborted) throw new DOMException('Stream resolution cancelled', 'AbortError');
  return source as CdnAudioSource;
}
