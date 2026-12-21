export interface CdnAudioSource {
  url: string;
  provider: 'yt-dlp' | 'rapidapi';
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
  if (!response.ok) throw new Error('Could not resolve this song (' + response.status + ')');
  const source = await response.json() as Partial<CdnAudioSource>;
  if (typeof source.url !== 'string' || new URL(source.url).protocol !== 'https:' ||
      (source.provider !== 'yt-dlp' && source.provider !== 'rapidapi')) {
    throw new Error('The song resolver did not return a valid CDN URL');
  }
  if (options.signal?.aborted) throw new DOMException('Stream resolution cancelled', 'AbortError');
  return source as CdnAudioSource;
}
