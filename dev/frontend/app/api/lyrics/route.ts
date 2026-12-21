import { NextRequest, NextResponse } from 'next/server';

function simplifyLyricsQuery(raw: string): string[] {
  const candidates: string[] = [];
  const add = (value: string) => {
    const clean = value.replace(/\s+/g, ' ').trim();
    if (clean.length >= 2 && clean.toLowerCase() !== raw.toLowerCase() && !candidates.includes(clean)) {
      candidates.push(clean);
    }
  };

  let cleaned = raw
    .replace(/\s*-\s*topic\b/gi, ' ')
    .replace(/\[[^\]]*\]/g, ' ')
    .replace(/\([^)]*\)/g, ' ')
    .replace(/\b(?:official|lyrical|lyric|music|full|video|audio|song|track|visualizer|remaster(?:ed)?|version|hd|hq|4k|8k|mv|m\/v|vevo)\b/gi, ' ')
    .replace(/\b(?:feat\.?|ft\.?)\s+[^|\-]+/gi, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  // Strip trailing pipe segments like "Kesariya - Brahmastra | Ranbir Kapoor | Pritam | Arijit Singh"
  const pipeParts = cleaned.split('|').map(part => part.replace(/^[\s\-:]+|[\s\-:]+$/g, '').trim()).filter(Boolean);
  if (pipeParts.length > 1) {
    const beforePipe = pipeParts[0];
    const lastPipe = pipeParts[pipeParts.length - 1];
    add(`${beforePipe.split(/\s*-\s*/)[0]} ${lastPipe}`);
    add(beforePipe);
    cleaned = beforePipe;
  }

  add(cleaned.replace(/\s*-\s*/g, ' '));

  const dashParts = cleaned.split(/\s+-\s+/).map(part => part.trim()).filter(Boolean);
  if (dashParts.length >= 2) {
    add(dashParts[0]);
    add(dashParts[dashParts.length - 1]);
  }

  return candidates.slice(0, 3);
}

async function searchLrclib(query: string): Promise<unknown[] | null> {
  const response = await fetch(`https://lrclib.net/api/search?q=${encodeURIComponent(query)}`, {
    headers: {
      Accept: 'application/json',
      'User-Agent': 'SyncBeats/1.0 (https://syncbeats.in)',
      'Lrclib-Client': 'SyncBeats/1.0',
    },
    signal: AbortSignal.timeout(8_000),
    next: { revalidate: 3600 },
  });
  if (!response.ok) return null;
  const results: unknown = await response.json();
  return Array.isArray(results) ? results : null;
}

// Keep the provider request off mobile browsers and their CORS/network path.
export async function GET(request: NextRequest) {
  const query = request.nextUrl.searchParams.get('q')?.trim();
  if (!query || query.length > 300) {
    return NextResponse.json({ error: 'A song query is required' }, { status: 400 });
  }
  try {
    let results = await searchLrclib(query);
    if (results === null) {
      return NextResponse.json({ error: 'Lyrics provider unavailable' }, { status: 502 });
    }
    if (results.length === 0) {
      for (const fallback of simplifyLyricsQuery(query)) {
        const retry = await searchLrclib(fallback);
        if (retry && retry.length > 0) {
          results = retry;
          break;
        }
      }
    }
    return NextResponse.json(results);
  } catch {
    return NextResponse.json({ error: 'Lyrics provider unavailable' }, { status: 503 });
  }
}
