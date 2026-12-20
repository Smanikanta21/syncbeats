"use client";

import { memo, useEffect, useMemo, useRef, useState, useCallback } from "react";
import { Music2, Loader2 } from "lucide-react";
import { cn } from "../../lib/utils";
import { computeLetterFrame, splitWordIntoUnits } from "../../lib/lyricsMotion";

/* ─── LRC Types ─────────────────────────────────────────────────────────── */
interface LyricWord {
  text: string;
  start: number; // seconds
  end: number;   // seconds
}

interface LyricLine {
  time: number;  // seconds
  endTime: number;
  text: string;
  words: LyricWord[];
  instrumental?: boolean; // no vocals here — render dots, not text
  unsynced?: boolean;     // plain lyrics fallback when provider has no timestamps
}

/* ─── LRC Parser ─────────────────────────────────────────────────────────── */
// Sung words land around 4 characters per second. The old 0.12 (≈8/sec) was
// speaking pace and made every estimate roughly half as long as the real vocal.
function parseLrc(lrc: string): LyricLine[] {
  const SECONDS_PER_CHAR = 0.25;
  const lines: LyricLine[] = [];

  // 1. Parse global offset (in milliseconds, can be positive or negative)
  const offsetMatch = lrc.match(/\[offset:([+-]?\d+)\]/i);
  const globalOffset = offsetMatch ? parseInt(offsetMatch[1]) / 1000 : 0;

  // 2. Parse timestamps and text. Blank timed lines (e.g. "[01:26.07] ") are how
  // LRC files mark the end of a vocal section — keep them as instrumental markers
  // instead of discarding them, or the previous line stays lit through the break.
  const re = /\[(\d{1,2}):(\d{2})(?:\.(\d{1,3}))?\](.*)/g;
  let match: RegExpExecArray | null;
  while ((match = re.exec(lrc)) !== null) {
    const m = parseInt(match[1]);
    const s = parseInt(match[2]);
    const ms = parseInt((match[3] ?? "0").padEnd(3, "0"));
    const text = match[4].trim();
    let time = (m * 60 + s + ms / 1000) - globalOffset;
    if (time < 0) time = 0;
    lines.push({ time, text, endTime: 0, words: [], instrumental: !text });
  }

  lines.sort((a, b) => a.time - b.time);
  if (!lines.length) return [];

  // Cover the intro: most files have no marker at 0, so t=0 would light up line 1.
  if (lines[0].time > 1 && !lines[0].instrumental) {
    lines.unshift({ time: 0, text: "", endTime: 0, words: [], instrumental: true });
  }

  // 3. Only for files that carry no explicit markers: guess where vocals end
  // from text length and insert a synthetic gap. The guess is bad — chars/second
  // says nothing about held notes — so never let it contradict a file that
  // already marks its own breaks, and only trust it for long gaps. At 2.5s it
  // was dropping dots into the middle of lines that were still being sung.
  const hasExplicitMarkers = lines.some(l => l.instrumental && l.time > 1);
  const finalLines: LyricLine[] = [];
  const GAP_THRESHOLD = 5; // seconds

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    finalLines.push(line);
    if (hasExplicitMarkers) continue;

    const nextLine = lines[i + 1];
    if (!nextLine || line.instrumental) continue;

    // Where the vocal probably ends, so a long instrumental tail gets its dots.
    const textLen = line.text.replace(/\s/g, "").length;
    const estimatedVocalTime = Math.max(1.5, textLen * SECONDS_PER_CHAR);
    const activeDuration = Math.min(nextLine.time - line.time, estimatedVocalTime);
    const endOfVocal = line.time + activeDuration;

    if (nextLine.time - endOfVocal > GAP_THRESHOLD) {
      finalLines.push({
        time: endOfVocal + 0.5,
        endTime: 0,
        text: "",
        words: [],
        instrumental: true,
      });
    }
  }

  // 4. Second pass: calculate word timings for all lines
  for (let i = 0; i < finalLines.length; i++) {
    const line = finalLines[i];
    line.endTime = i < finalLines.length - 1 ? finalLines[i + 1].time : line.time + 5;
    if (line.instrumental) continue;

    // Check for Enhanced LRC tags e.g. <00:12.34> word
    const wordMatches = Array.from(line.text.matchAll(/<(\d{2}):(\d{2})\.(\d{2,3})>([^<]+)/g));

    if (wordMatches.length > 0) {
      line.words = wordMatches.map((wm) => {
        const wm_m = parseInt(wm[1]);
        const wm_s = parseInt(wm[2]);
        const wm_ms = parseInt(wm[3].padEnd(3, "0"));
        let start = (wm_m * 60 + wm_s + wm_ms / 1000) - globalOffset;
        if (start < 0) start = 0;
        const text = wm[4].trim();
        return { text, start, end: 0 };
      });
      for (let j = 0; j < line.words.length; j++) {
        line.words[j].end = j < line.words.length - 1 ? line.words[j + 1].start : line.endTime;
      }
      line.text = line.text.replace(/<\d{2}:\d{2}\.\d{2,3}>/g, "").trim();
    } else {
      // Spread the words over the line, capped by a realistic singing rate. The
      // old 0.12s/char (8 chars/sec — speaking pace, not singing) finished a
      // 4-second line in under 2, so the highlight raced seconds ahead of the
      // singer. At 0.25 the cap only bites on short lines held over a long gap;
      // normal phrases now fill their whole line.
      // ponytail: fixed rate, real per-word timings only exist in Enhanced LRC.
      const rawWords = line.text.trim().split(/\s+/).filter(Boolean);
      const totalChars = Math.max(1, line.text.replace(/\s/g, "").length);
      let currentTimeAcc = line.time;
      const activeDuration = Math.min(
        line.endTime - line.time,
        Math.max(1.5, totalChars * SECONDS_PER_CHAR)
      );

      line.words = rawWords.map((word) => {
        const wordChars = word.length;
        const wordDuration = (wordChars / totalChars) * activeDuration;
        const start = currentTimeAcc;
        const end = start + wordDuration;
        currentTimeAcc = end;
        return { text: word, start, end };
      });
    }
  }

  return finalLines;
}

/* ─── Track Title Cleaner ────────────────────────────────────────────────── */
function cleanForSearch(rawTitle: string, providedArtist?: string | null): { title: string; artist: string } {
  let cleaned = rawTitle;

  // Remove timestamps or ID prefixes/suffixes
  cleaned = cleaned.replace(/^\d+[_-\s]*/, '');
  cleaned = cleaned.replace(/\.[^.]+$/, '');
  cleaned = cleaned.replace(/_/g, ' ');

  // Remove common YouTube fluff (including pipe-separated film/cast suffixes)
  cleaned = cleaned.replace(/\[.*?\]/g, ' ');
  cleaned = cleaned.replace(/\(.*?\)/g, ' ');
  cleaned = cleaned.replace(/\b(?:official\s*(?:music|lyric(?:al)?|audio|hd|4k)?\s*(?:video|audio|song|track|visualizer)?|full\s*(?:video|audio|song)|video\s*song|lyrical(?:\s*video)?|lyric\s*video|lyrics|audio\s*only|visualizer|remaster(?:ed)?)\b/gi, ' ');
  cleaned = cleaned.replace(/\b(?:4k|8k|hd|hq|mv|m\/v)\b/gi, ' ');

  const pipeIdx = cleaned.indexOf('|');
  if (pipeIdx >= 2) {
    cleaned = cleaned.slice(0, pipeIdx);
  }

  // Clean up extra spaces and trailing punctuation
  cleaned = cleaned.replace(/\s+/g, ' ').replace(/^[\s\-:|]+|[\s\-:|]+$/g, '').trim();

  const cleanedArtist = providedArtist?.replace(/\s*-\s*topic$/i, '').trim() ?? '';
  // If we already have a dedicated artist, just return the cleaned title
  if (cleanedArtist && !/^unknown(?: artist)?$/i.test(cleanedArtist) && !/^live stream$/i.test(cleanedArtist)) {
    return { title: cleaned, artist: cleanedArtist };
  }

  // Try to split "Artist - Title" or "Artist: Title"
  if (cleaned.includes(' - ')) {
    const parts = cleaned.split(' - ');
    return { artist: parts[0].trim(), title: parts.slice(1).join(' - ').trim() };
  }
  if (cleaned.includes(' : ')) {
    const parts = cleaned.split(' : ');
    return { artist: parts[0].trim(), title: parts.slice(1).join(' : ').trim() };
  }
  if (cleaned.includes('-')) {
    // some tracks have "Artist-Title"
    const parts = cleaned.split('-');
    return { artist: parts[0].trim(), title: parts.slice(1).join('-').trim() };
  }

  return { title: cleaned, artist: "" };
}

/* ─── LrcLib fetcher ─────────────────────────────────────────────────────── */
async function fetchLyrics(
  rawTitle: string,
  rawArtist?: string | null,
  duration?: number,
  signal?: AbortSignal
): Promise<LyricLine[] | null> {
  const { title, artist } = cleanForSearch(rawTitle, rawArtist);

  // Build a generic query for the 'q=' endpoint which searches all fields (artist, track, album)
  // This is much more robust for messy YouTube titles.
  const query = artist ? `${artist} ${title}` : title;
  const url = `/api/lyrics?q=${encodeURIComponent(query)}`;

  const res = await fetch(url, {
    headers: { "Lrclib-Client": "SyncBeats/1.0" },
    signal,
  });
  if (!res.ok) throw new Error("Lyrics provider unavailable");
  const data = await res.json();
  if (!Array.isArray(data)) throw new Error("Invalid lyrics response");
  if (!data.length) return null;

  const synced = data.filter((d: any) => d.syncedLyrics);
  // Prefer the result whose length matches ours. Search is relevance-sorted, so
  // the top hit is often a remix/live/sped-up cut whose timings are seconds off.
  const bestSynced =
    (duration && Number.isFinite(duration) && duration > 0
      ? synced.find((d: any) => Math.abs((d.duration ?? 0) - duration) <= 2)
      : null) ?? synced[0];
  if (bestSynced?.syncedLyrics) {
    return parseLrc(bestSynced.syncedLyrics);
  }

  const plain = data.filter((d: any) => typeof d.plainLyrics === 'string' && d.plainLyrics.trim());
  const bestPlain =
    (duration && Number.isFinite(duration) && duration > 0
      ? plain.find((d: any) => Math.abs((d.duration ?? 0) - duration) <= 2)
      : null) ?? plain[0];
  if (!bestPlain?.plainLyrics) return null;

  return bestPlain.plainLyrics
    .split(/\r?\n/)
    .map((line: string) => line.trim())
    .filter(Boolean)
    .map((text: string) => ({ time: 0, endTime: 0, text, words: [], unsynced: true }));
}

/* ─── Sub-frame playback clock ────────────────────────────────────────────────
   `currentTime` is React state polled off the audio clock every 250ms, so using
   it raw makes every line land up to a quarter second late. Interpolate with
   wall time between updates and re-base whenever a real reading arrives, so the
   error stays bounded by the audio clock rather than by the poll interval. */
function interpolatedClock(
  timeRef: React.MutableRefObject<number>,
  dataRef?: React.MutableRefObject<{ isPlaying: boolean } | any>
) {
  let base = timeRef.current;
  let baseWall = performance.now();
  return () => {
    if (timeRef.current !== base) {
      base = timeRef.current;
      baseWall = performance.now();
    }
    const isPlaying = dataRef?.current?.isPlaying ?? true;
    return isPlaying ? base + (performance.now() - baseWall) / 1000 : base;
  };
}

/* ─── SyncedLyrics Component ─────────────────────────────────────────────── */
interface SyncedLyricsProps {
  title: string | null;
  artist?: string | null;
  currentTime?: number;     // seconds
  duration?: number;        // seconds — used to match the right lyrics version
  dataRef?: React.MutableRefObject<{ rawAudioData: Uint8Array | null; isPlaying: boolean } | any>;
  getPosition?: () => number;
  onSeek?: (secs: number) => void;
}

export function SyncedLyrics({ title, artist, currentTime = 0, duration, dataRef, getPosition, onSeek }: SyncedLyricsProps) {
  const [lines, setLines] = useState<LyricLine[]>([]);
  const [status, setStatus] = useState<"idle" | "loading" | "error" | "no-lyrics">("idle");
  const [activeIdx, setActiveIdx] = useState(0);
  const [retryCount, setRetryCount] = useState(0);
  const lineRefs = useRef<(HTMLElement | null)[]>([]);
  const lineRefSetters = useRef<((el: HTMLButtonElement | null) => void)[]>([]);
  const getLineRefSetter = useCallback((idx: number) => {
    let setter = lineRefSetters.current[idx];
    if (!setter) {
      setter = (el: HTMLButtonElement | null) => { lineRefs.current[idx] = el; };
      lineRefSetters.current[idx] = setter;
    }
    return setter;
  }, []);
  const scrollRef = useRef<HTMLDivElement>(null);
  const rafRef = useRef<number>(0);
  const lastIdxRef = useRef(-1);

  /* ── Browsing mode ───────────────────────────────────────────────────────
     Scrolling by hand means you want to read, not watch: every line unblurs
     and auto-follow backs off until you stop. Keyed off wheel/touch (user
     intent) rather than the scroll event, which our own scrollIntoView fires
     too — no need to disambiguate the two. */
  const [browsing, setBrowsing] = useState(false);
  const browseTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const nudgeBrowse = useCallback(() => {
    setBrowsing(true);
    if (browseTimer.current) clearTimeout(browseTimer.current);
    browseTimer.current = setTimeout(() => setBrowsing(false), 3000);
  }, []);

  // Tapping a line seeks to it and hands control straight back to auto-follow.
  const seekToLine = useCallback((t: number) => {
    if (browseTimer.current) clearTimeout(browseTimer.current);
    setBrowsing(false);
    onSeek?.(t);
  }, [onSeek]);

  useEffect(() => () => { if (browseTimer.current) clearTimeout(browseTimer.current); }, []);

  /* ── Fetch lyrics when track changes ─────────────────────────────────── */
  const durationKey = duration && Number.isFinite(duration) && duration > 0 ? Math.round(duration) : 0;
  const isUnsynced = lines.length > 0 && lines.every(line => line.unsynced);

  useEffect(() => {
    setLines([]);
    setActiveIdx(0);
    lastIdxRef.current = -1;
    if (!title) {
      setStatus("idle");
      return;
    }
    setStatus("loading");
    const controller = new AbortController();

    // Saved rooms already have track metadata, even before audio is decoded.
    // Search immediately; when duration arrives, refine the version match.
    fetchLyrics(title, artist, durationKey || undefined, controller.signal)
      .then(result => {
        if (controller.signal.aborted) return;
        if (result && result.length > 0) {
          setLines(result);
          setStatus("idle");
        } else {
          setStatus("no-lyrics");
        }
      })
      .catch(() => {
        if (!controller.signal.aborted) setStatus("error");
      });
    // A late response must not replace lyrics after a track change or rejoin.
    return () => controller.abort();
  }, [title, artist, durationKey, retryCount]);

  /* ── rAF-driven active line tracker (device-native FPS) ─────────────── */
  const timeRef = useRef(currentTime);
  const getPosRef = useRef(getPosition);
  useEffect(() => { timeRef.current = currentTime; }, [currentTime]);
  useEffect(() => { getPosRef.current = getPosition; }, [getPosition]);

  useEffect(() => {
    if (lines.length === 0 || isUnsynced) return;

    const clock = interpolatedClock(timeRef, dataRef);
    const readTime = () => {
      const live = getPosRef.current?.();
      return typeof live === "number" && Number.isFinite(live) ? live : clock();
    };
    const tick = () => {
      if (document.hidden) {
        rafRef.current = requestAnimationFrame(tick);
        return;
      }
      const t = readTime();
      let idx = 0;
      for (let i = lines.length - 1; i >= 0; i--) {
        if (t >= lines[i].time) { idx = i; break; }
      }

      if (idx !== lastIdxRef.current) {
        lastIdxRef.current = idx;
        setActiveIdx(idx);
      }

      rafRef.current = requestAnimationFrame(tick);
    };

    rafRef.current = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(rafRef.current);
  }, [lines, isUnsynced, dataRef]);

  // Scroll using layout offsetTop (unaffected by transform scale mid-transition)
  // so auto-follow never double-jumps against the active line's zoom.
  useEffect(() => {
    if (browsing || isUnsynced) return;
    const container = scrollRef.current;
    const line = lineRefs.current[activeIdx];
    if (!container || !line) return;
    const targetTop = line.offsetTop - (container.clientHeight - line.offsetHeight) / 2;
    const behavior = window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth';
    container.scrollTo({ top: Math.max(0, targetTop), behavior });
  }, [activeIdx, browsing, isUnsynced]);

  /* ── Status screens ──────────────────────────────────────────────────── */
  if (!title) {
    return (
      <div className="flex flex-col items-center justify-center h-full gap-2 text-foreground/30">
        <Music2 className="w-7 h-7" />
        <p className="text-xs font-semibold tracking-wide">Nothing playing</p>
      </div>
    );
  }

  if (status === "loading") {
    return (
      <div className="flex flex-col items-center justify-center h-full gap-2 text-foreground/30">
        <Loader2 className="w-6 h-6 animate-spin" />
        <p className="text-xs font-semibold tracking-wide">Fetching lyrics…</p>
      </div>
    );
  }

  if (status === "no-lyrics" || status === "error") {
    return (
      <div className="flex flex-col items-center justify-center h-full gap-6 text-foreground/50">
        <InstrumentalDots className="scale-150" />
        <p className="text-[11px] font-semibold opacity-50">
          {status === "error" ? "Couldn't load lyrics" : "No timed lyrics found"}
        </p>
        <button type="button" onClick={() => setRetryCount(count => count + 1)} className="text-xs font-medium text-foreground/70 hover:text-foreground underline underline-offset-4">
          Try again
        </button>
      </div>
    );
  }

  /* ── Lyrics view ─────────────────────────────────────────────────────── */
  return (
    <div className="relative flex-1 min-h-0 h-full overflow-hidden">
      <div
        ref={scrollRef}
        tabIndex={0}
        aria-label="Lyrics"
        className="h-full overflow-y-auto overflow-x-hidden overscroll-contain scrollbar-hide px-4 sm:px-6 py-8 space-y-6 focus-visible:outline-2 focus-visible:outline-foreground/40"
        onKeyDown={event => { if (['ArrowUp', 'ArrowDown', 'PageUp', 'PageDown', 'Home', 'End'].includes(event.key)) nudgeBrowse(); }}
        onWheel={nudgeBrowse}
        onTouchMove={nudgeBrowse}
        style={{
          scrollbarWidth: "none",
          maskImage: "linear-gradient(to bottom, transparent 0%, black 10%, black 90%, transparent 100%)",
          WebkitMaskImage: "linear-gradient(to bottom, transparent 0%, black 10%, black 90%, transparent 100%)"
        }}
      >
        {isUnsynced && (
          <p className="text-[11px] font-medium text-foreground/45 tracking-wide">Unsynced lyrics</p>
        )}
        {lines.map((line, i) => {
          const isActive = !isUnsynced && i === activeIdx;
          const isPast = !isUnsynced && i < activeIdx;
          const distance = Math.abs(i - activeIdx);

          // No vocals here — show the dots only while this break is active (Apple
          // Music behaviour), and take up no space otherwise so the surrounding
          // lyrics don't get pushed apart by every instrumental marker.
          if (line.instrumental) {
            if (!isActive) return null;
            return (
              <div key={i} ref={el => { lineRefs.current[i] = el; }}>
                <div className="h-9 flex items-center">
                  <InstrumentalDots />
                </div>
              </div>
            );
          }

          if (isUnsynced) {
            return (
              <p key={i} className="text-foreground/85 font-display text-lg sm:text-xl md:text-2xl font-bold leading-snug text-left select-text tracking-tight">
                {line.text}
              </p>
            );
          }

          return (
            <LyricLineRow
              key={i}
              line={line}
              isActive={isActive}
              isPast={isPast}
              distance={distance}
              browsing={browsing}
              canSeek={!!onSeek}
              onSelect={seekToLine}
              lineRef={getLineRefSetter(i)}
              timeRef={timeRef}
              getPosRef={getPosRef}
              dataRef={dataRef}
            />
          );
        })}
      </div>
    </div>
  );
}

const LyricLineRow = memo(function LyricLineRow({
  line,
  isActive,
  isPast,
  distance,
  browsing,
  canSeek,
  onSelect,
  lineRef,
  timeRef,
  getPosRef,
  dataRef,
}: {
  line: LyricLine;
  isActive: boolean;
  isPast: boolean;
  distance: number;
  browsing: boolean;
  canSeek: boolean;
  onSelect: (time: number) => void;
  lineRef: (el: HTMLButtonElement | null) => void;
  timeRef: React.MutableRefObject<number>;
  getPosRef: React.MutableRefObject<(() => number) | undefined>;
  dataRef?: React.MutableRefObject<{ isPlaying: boolean } | any>;
}) {
  const opacity = browsing
    ? 0.88
    : isActive
      ? 1
      : isPast
        ? Math.max(0.18, 0.34 - distance * 0.04)
        : Math.max(0.2, 0.44 - distance * 0.045);

  return (
    <button
      type="button"
      ref={lineRef}
      onClick={() => onSelect(line.time)}
      aria-label={`Play from "${line.text}"`}
      style={{ WebkitTapHighlightColor: "transparent" }}
      className={cn("block w-full text-left py-1 sm:py-1.5", canSeek && "cursor-pointer")}
    >
      {/* Keep the sentence itself at scale(1) so only the sung letters wave/scale smoothly with the vocal timing. */}
      <div
        className="text-foreground font-display text-[22px] sm:text-2xl md:text-[28px] font-extrabold leading-[1.35] text-left select-none tracking-[-0.01em] max-w-[92%] sm:max-w-[84%] transition-opacity duration-300 ease-[cubic-bezier(0.22,1,0.36,1)] hover:opacity-100"
        style={{ opacity }}
      >
        {isActive ? (
          <ActiveLine line={line} timeRef={timeRef} getPosRef={getPosRef} dataRef={dataRef} />
        ) : (
          <span className={browsing ? "text-foreground/85" : "text-foreground/75"}>{line.text}</span>
        )}
      </div>
    </button>
  );
});

/* ─── Instrumental Dots ──────────────────────────────────────────────────────
   Shown for stretches of a song with no vocals. Real circles, not "." glyphs
   scaled on one axis — stretching type smears it, which is what made the old
   version look broken. The pulse itself lives in globals.css (.lyric-dot) so
   the lyrics panel and the landing-page preview stay identical, and the
   reduced-motion block covers both for free. */
function InstrumentalDots({ className }: { className?: string }) {
  return (
    <div className={cn("flex items-center gap-2 pointer-events-none", className)} aria-hidden="true">
      {[0, 1, 2].map(i => (
        <span
          key={i}
          className="lyric-dot w-2 h-2 rounded-full bg-foreground"
          style={{ animationDelay: `${i * 0.18}s` }}
        />
      ))}
    </div>
  );
}

/* ─── Letter-by-Letter Active Line Renderer (Apple Music wave, GPU only) ──── */
function ActiveLine({
  line,
  timeRef,
  getPosRef,
  dataRef,
}: {
  line: LyricLine;
  timeRef: React.MutableRefObject<number>;
  getPosRef: React.MutableRefObject<(() => number) | undefined>;
  dataRef?: React.MutableRefObject<{ isPlaying: boolean } | any>;
}) {
  const letterRefs = useRef<(HTMLSpanElement | null)[]>([]);
  const lastFramesRef = useRef<string[]>([]);

  const { words, glyphs } = useMemo(() => {
    const mappedWords: Array<{ units: string[]; startIndex: number }> = [];
    const flat: Array<{ start: number; end: number; letterIndex: number; letterCount: number }> = [];
    let cursor = 0;
    for (const word of line.words) {
      const units = splitWordIntoUnits(word.text);
      mappedWords.push({ units, startIndex: cursor });
      for (let k = 0; k < units.length; k++) {
        flat.push({ start: word.start, end: word.end, letterIndex: k, letterCount: units.length });
      }
      cursor += units.length;
    }
    return { words: mappedWords, glyphs: flat };
  }, [line.words]);

  useEffect(() => {
    if (!glyphs.length) return;
    lastFramesRef.current = new Array(glyphs.length).fill("");
    const reducedMotion = typeof window !== "undefined" && window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
    let rafId: number;
    const clock = interpolatedClock(timeRef, dataRef);
    const readTime = () => {
      const live = getPosRef.current?.();
      return typeof live === "number" && Number.isFinite(live) ? live : clock();
    };
    const tick = () => {
      if (!document.hidden) {
        const t = readTime();
        for (let i = 0; i < glyphs.length; i++) {
          const el = letterRefs.current[i];
          if (!el) continue;
          const g = glyphs[i];
          const frame = computeLetterFrame(t, g.start, g.end, g.letterIndex, g.letterCount, reducedMotion);
          const op = frame.opacity.toFixed(3);
          const tr = reducedMotion || (frame.scale === 1 && frame.liftPx === 0)
            ? "translate3d(0,0,0) scale(1)"
            : `translate3d(0,${frame.liftPx.toFixed(2)}px,0) scale(${frame.scale.toFixed(3)})`;
          const key = op + "|" + tr;
          if (lastFramesRef.current[i] === key) continue;
          lastFramesRef.current[i] = key;
          el.style.opacity = op;
          el.style.transform = tr;
        }
      }
      rafId = requestAnimationFrame(tick);
    };
    tick();
    return () => cancelAnimationFrame(rafId);
  }, [glyphs, timeRef, getPosRef, dataRef]);

  if (!line.words.length) {
    return <span>{line.text}</span>;
  }

  return (
    <>
      {words.map((word, wIdx) => (
        <span
          key={wIdx}
          className="inline-block whitespace-nowrap"
          style={{ marginRight: "0.26em" }}
        >
          {word.units.map((unit, uIdx) => {
            const flatIdx = word.startIndex + uIdx;
            return (
              <span
                key={uIdx}
                ref={el => { letterRefs.current[flatIdx] = el; }}
                className="inline-block"
                style={{ opacity: 0.34, transformOrigin: "center 78%" }}
              >
                {unit}
              </span>
            );
          })}
        </span>
      ))}
    </>
  );
}
