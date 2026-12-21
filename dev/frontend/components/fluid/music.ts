export type MusicBands = [number, number, number];
export type ImmersiveMotion = { bands: MusicBands; motion: number; opacity: number };
export type FluidDrive = {
  time: number;
  motion: number;
  bands: MusicBands;
  intensity: number;
  paletteA: MusicBands;
  paletteB: MusicBands;
};

export const INITIAL_IMMERSIVE_MOTION: ImmersiveMotion = { bands: [0, 0, 0], motion: 0, opacity: 0 };
const unit = (value: number) => Number.isFinite(value) ? Math.max(0, Math.min(1, value)) : 0;
const ease = (from: number, to: number, dt: number, seconds: number) => from + (to - from) * (1 - Math.exp(-dt / seconds));

/** Fast onset response; bass lingers while treble ripples dissipate quickly. */
export function advanceImmersiveMotion(previous: ImmersiveMotion, energy: MusicBands, onsets: MusicBands, playing: boolean, dt: number, intensity: number): ImmersiveMotion {
  const h = Number.isFinite(dt) ? Math.max(0, Math.min(0.1, dt)) : 0;
  const releases = [0.85, 0.5, 0.18];
  const bands = previous.bands.map((level, index) => {
    const target = playing ? Math.max(unit(energy[index]), unit(onsets[index])) : 0;
    return ease(level, target, h, target > level ? 0.045 : releases[index]);
  }) as MusicBands;
  const motion = ease(previous.motion, playing ? 1 : 0, h, playing ? 0.35 : 0.85);
  const energyLevel = bands[0] * 0.6 + bands[1] * 0.3 + bands[2] * 0.1;
  const opacity = ease(previous.opacity, (playing ? 0.44 + energyLevel * 0.38 : 0.25) * unit(intensity), h, 0.65);
  return { bands, motion, opacity };
}

/** Keep the flow phase aligned to the room without putting time into React state. */
export function immersivePhase(now: number, offset: number, epoch?: number | null): number {
  const start = typeof epoch === 'number' && Number.isFinite(epoch) && epoch > 0 ? epoch : 0;
  return Math.max(0, (now + (Number.isFinite(offset) ? offset : 0) - start) / 1000) % 3600;
}

const DEFAULT_FLUID_PALETTE: readonly [string, string] = ['#8b5cf6', '#ec4899'];

function parseHexRgb(hex: string | undefined | null): MusicBands | null {
  if (!hex || typeof hex !== 'string') return null;
  const clean = hex.trim().replace(/^#/, '');
  const expanded = clean.length === 3 ? clean.split('').map(ch => ch + ch).join('') : clean;
  if (!/^[0-9a-fA-F]{6}$/.test(expanded)) return null;
  return [
    parseInt(expanded.slice(0, 2), 16) / 255,
    parseInt(expanded.slice(2, 4), 16) / 255,
    parseInt(expanded.slice(4, 6), 16) / 255,
  ];
}

function liftFluidRgb(rgb: MusicBands, minPeak = 0.72): MusicBands {
  const peak = Math.max(rgb[0], rgb[1], rgb[2]);
  if (peak <= 0.001 || peak >= minPeak) return [...rgb];
  const scale = minPeak / peak;
  return [
    Math.min(1, rgb[0] * scale),
    Math.min(1, rgb[1] * scale),
    Math.min(1, rgb[2] * scale),
  ];
}

function isUsableCoverColor(rgb: MusicBands): boolean {
  const peak = Math.max(rgb[0], rgb[1], rgb[2]);
  const floor = Math.min(rgb[0], rgb[1], rgb[2]);
  const sat = peak > 0 ? (peak - floor) / peak : 0;
  // Dark jackets/letterboxing (e.g. #101010, #301030) disappear against the dark room background.
  if (peak < 0.28) return false;
  if (sat < 0.14 && peak < 0.45) return false;
  return true;
}

/**
 * Resolve visible dye colors for Aggressive (fluid) mode.
 * Falls back to the user's profile gradient colors when cover art is missing,
 * dark, or near-black/gray so the fluid never collapses to a black screen.
 */
export function resolveFluidPalette(
  palette: readonly [string, string] | null | undefined,
  fallbackColors: readonly (string | undefined | null)[],
): [MusicBands, MusicBands] {
  const fallbackA = parseHexRgb(fallbackColors[0]) ?? parseHexRgb(DEFAULT_FLUID_PALETTE[0])!;
  const fallbackB = parseHexRgb(fallbackColors[1]) ?? parseHexRgb(fallbackColors[0]) ?? parseHexRgb(DEFAULT_FLUID_PALETTE[1])!;
  const liftedFallback: [MusicBands, MusicBands] = [liftFluidRgb(fallbackA), liftFluidRgb(fallbackB)];

  if (!palette) return liftedFallback;
  const coverA = parseHexRgb(palette[0]);
  const coverB = parseHexRgb(palette[1]);
  const aliveA = coverA && isUsableCoverColor(coverA) ? liftFluidRgb(coverA) : null;
  const aliveB = coverB && isUsableCoverColor(coverB) ? liftFluidRgb(coverB) : null;

  if (!aliveA && !aliveB) return liftedFallback;
  if (aliveA && aliveB) return [aliveA, aliveB];
  const single = (aliveA ?? aliveB)!;
  return [[...single], [...single]];
}
