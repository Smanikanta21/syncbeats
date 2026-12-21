export interface LetterFrame {
  opacity: number;
  scale: number;
  liftPx: number;
  settled: boolean;
}

// Keep abjad/Indic/Thai connected scripts intact so ligatures and vowel signs never detach.
const COMPLEX_SCRIPT_RE = /[\u0600-\u06FF\u0900-\u0DFF\u0E00-\u0E7F]/;

export function splitWordIntoUnits(word: string): string[] {
  if (!word) return [];
  if (COMPLEX_SCRIPT_RE.test(word)) return [word];
  if (typeof Intl !== 'undefined' && 'Segmenter' in Intl) {
    const segmenter = new Intl.Segmenter(undefined, { granularity: 'grapheme' });
    return Array.from(segmenter.segment(word), item => item.segment);
  }
  return Array.from(word);
}

const smoothstep = (edge0: number, edge1: number, x: number): number => {
  if (edge1 <= edge0) return x >= edge1 ? 1 : 0;
  const u = Math.max(0, Math.min(1, (x - edge0) / (edge1 - edge0)));
  return u * u * (3 - 2 * u);
};

/**
 * Compute GPU-only opacity/scale/lift for a single letter (or shaped word unit)
 * within its word's [wordStart, wordEnd] interval.
 */
export function computeLetterFrame(
  t: number,
  wordStart: number,
  wordEnd: number,
  letterIndex: number,
  letterCount: number,
  reducedMotion = false,
): LetterFrame {
  const count = Math.max(1, letterCount);
  const wordDuration = Math.max(0.08, wordEnd - wordStart);
  const step = wordDuration / count;
  const letterStart = wordStart + letterIndex * step;
  const riseDuration = Math.max(0.09, Math.min(0.42, step * 1.9));
  const opacity = 0.34 + 0.66 * smoothstep(letterStart, letterStart + riseDuration, t);

  if (reducedMotion) {
    return {
      opacity,
      scale: 1,
      liftPx: 0,
      settled: t <= letterStart || t >= letterStart + riseDuration,
    };
  }

  // Longer sung words (e.g. a held "yeah") bloom taller and linger longer than quick syllables.
  const holdFactor = Math.max(0, Math.min(1, (wordDuration - 0.16) / 0.95));
  const scaleAmp = 0.085 + holdFactor * 0.095;
  const liftAmp = 1.6 + holdFactor * 2.2;
  const peakTime = letterStart + Math.min(0.28, Math.max(0.07, step * 0.6));
  const lead = Math.min(0.14, Math.max(0.05, step * 0.55));
  const decay = Math.min(0.55, Math.max(0.22, wordDuration * 0.42));
  const waveStart = letterStart - lead;
  const waveEnd = peakTime + decay;

  let wave = 0;
  if (t > waveStart && t < peakTime) {
    wave = smoothstep(waveStart, peakTime, t);
  } else if (t >= peakTime && t < waveEnd) {
    wave = 1 - smoothstep(peakTime, waveEnd, t);
  }

  return {
    opacity,
    scale: 1 + scaleAmp * wave,
    liftPx: wave > 0 ? -liftAmp * wave : 0,
    settled: t <= waveStart || (t >= waveEnd && t >= letterStart + riseDuration),
  };
}
