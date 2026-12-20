"use client";

import { useRef, useCallback, useEffect, useState, useMemo, useId } from "react";
import { SlidersHorizontal, RotateCcw, ChevronDown, Settings, Check, Mic2 } from "lucide-react";
import { motion, AnimatePresence } from "framer-motion";
import { useSettings, AppSettings } from "../../hooks/useSettings";
import { useVisualizer } from "../../context/VisualizerContext";
import { getSocket } from "../../lib/socket";
import { cn } from "../../lib/utils";
import { HoverExpandPill } from "../HoverExpandPill";
import { SyncedLyrics } from "./SyncedLyrics";
import { usePageVisible } from '../../hooks/usePageVisible';

/* ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
   Apple AirPods-style EQ + Ambient Visualizer
   ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━ */

/* ─── EQ bands (7 filters, 3 visible anchors) ──────────────────────────── */
const BANDS = [
  { freq: 60,    label: "LOW",  group: 0 },
  { freq: 200,   label: "",     group: 0 },
  { freq: 500,   label: "",     group: 1 },
  { freq: 1000,  label: "MID",  group: 1 },
  { freq: 3000,  label: "",     group: 1 },
  { freq: 7000,  label: "",     group: 2 },
  { freq: 12000, label: "HIGH", group: 2 },
];
const ANCHOR_IDX = [0, 3, 6];

const PRESETS: Record<string, number[]> = {
  "Flat":         [0,  0,  0,  0,  0,  0,  0],
  "Bass Boost":   [7,  6,  3,  0,  0,  0,  0],
  "Treble Boost": [0,  0,  0,  0,  3,  6,  7],
  "Vocal":        [-2, 0,  4,  5,  4,  2, -1],
  "Electronic":   [6,  4,  0, -1,  2,  5,  6],
  "Acoustic":     [4,  3,  1,  0,  1,  3,  4],
  "Hip-Hop":      [6,  5,  2,  0, -1,  1,  3],
  "Rock":         [4,  2,  0, -1,  2,  4,  4],
  "Jazz":         [3,  2,  2,  0, -1,  2,  3],
  "Classical":    [4,  2,  0, -1, -1,  2,  4],
};

const DB_MAX = 12;
const DB_MIN = -12;

/* ─── Visualizer configuration ─────────────────────────────────────────── */
const VIS_BARS      = 48;    // number of visible bars
const BAR_GAP       = 3;     // px gap between bars
const BAR_RADIUS    = 2;     // rounded cap radius

interface AudioEQProps {
  eqGains: number[];
  setEqBand: (index: number, gain: number) => void;
  setAllEqBands?: (gains: number[]) => void;
  onOpenVisuals?: () => void;
  trackTitle?: string | null;
  trackArtist?: string | null;
  currentTime?: number;
  duration?: number;
  isPlaying?: boolean;
  getPosition?: () => number;
}

/* ─── Build logarithmic bin-to-bar mapping table ─────────────────────────
   Maps VIS_BARS bars → ranges of FFT bins using continuous log bin ranges so
   all 48 bars are active from 30Hz up to 10kHz.                            */
function buildLogBinMap(numBars: number, fftBins: number, sampleRate: number): Array<[number, number]> {
  const nyquist   = sampleRate / 2;
  const minFreq   = 30;
  const maxFreq   = Math.min(10000, nyquist); // 10kHz max for 100% active FFT coverage across all 48 bars
  const logMin    = Math.log10(minFreq);
  const logMax    = Math.log10(maxFreq);
  const map: Array<[number, number]> = [];

  for (let i = 0; i < numBars; i++) {
    const fLo = Math.pow(10, logMin + (logMax - logMin) * (i / numBars));
    const fHi = Math.pow(10, logMin + (logMax - logMin) * ((i + 1) / numBars));
    const binLo = Math.max(0, Math.floor((fLo / nyquist) * fftBins));
    const binHi = Math.min(fftBins - 1, Math.max(binLo + 1, Math.ceil((fHi / nyquist) * fftBins)));
    map.push([binLo, binHi]);
  }
  return map;
}

/* ─── Parse Hex/RGB/HSL string to { r, g, b } ──────────────────────────── */
function parseColorToRgb(colorStr: string): { r: number; g: number; b: number } {
  if (!colorStr) return { r: 0, g: 229, b: 255 };

  if (colorStr.startsWith("hsl")) {
    const matches = colorStr.match(/\d+/g);
    if (matches && matches.length >= 3) {
      const h = Number(matches[0]) / 360;
      const s = Number(matches[1]) / 100;
      const l = Number(matches[2]) / 100;
      let r, g, b;
      if (s === 0) {
        r = g = b = l;
      } else {
        const hue2rgb = (p: number, q: number, t: number) => {
          if (t < 0) t += 1;
          if (t > 1) t -= 1;
          if (t < 1/6) return p + (q - p) * 6 * t;
          if (t < 1/2) return q;
          if (t < 2/3) return p + (q - p) * (2/3 - t) * 6;
          return p;
        };
        const q = l < 0.5 ? l * (1 + s) : l + s - l * s;
        const p = 2 * l - q;
        r = hue2rgb(p, q, h + 1/3);
        g = hue2rgb(p, q, h);
        b = hue2rgb(p, q, h - 1/3);
      }
      return { r: Math.round(r * 255), g: Math.round(g * 255), b: Math.round(b * 255) };
    }
  }

  if (colorStr.startsWith("rgb")) {
    const matches = colorStr.match(/\d+/g);
    if (matches && matches.length >= 3) {
      return { r: Number(matches[0]), g: Number(matches[1]), b: Number(matches[2]) };
    }
  }

  let hex = colorStr.replace("#", "");
  if (hex.length === 3) {
    hex = hex.split("").map(c => c + c).join("");
  }
  if (hex.length === 6) {
    const num = parseInt(hex, 16);
    return { r: (num >> 16) & 255, g: (num >> 8) & 255, b: num & 255 };
  }

  return { r: 0, g: 229, b: 255 };
}

/* ─── Interpolate Ambient Colors across frequency spectrum ─────────────── */
function getAmbientHueForPosition(t: number, ambientColors?: AppSettings['ambientColors']): number {
  if (!ambientColors) {
    return (185 + t * 75) % 360;
  }
  const { subHue = 320, bassHue = 0, lowMidHue = 40, midHue = 120, upperMidHue = 200, highHue = 280 } = ambientColors;
  const hues = [subHue, bassHue, lowMidHue, midHue, upperMidHue, highHue];
  const pos = t * (hues.length - 1);
  const idx = Math.floor(pos);
  const frac = pos - idx;
  if (idx >= hues.length - 1) return hues[hues.length - 1];

  const h1 = hues[idx];
  const h2 = hues[idx + 1];
  let diff = (h2 - h1) % 360;
  if (diff > 180) diff -= 360;
  if (diff < -180) diff += 360;
  return (h1 + diff * frac + 360) % 360;
}

/* ─── Get exact RGB at bar position t (0.0 to 1.0) matching ambient theme settings ─── */
function getBarRgbAtPosition(t: number, settings: AppSettings): { r: number; g: number; b: number } {
  if (settings.ambientEnabled === false) {
    return { r: 0, g: 229, b: 255 }; // Default fallback cyan
  }

  const nodes = settings.gradientSettings?.nodes;
  if (nodes && nodes.length >= 2) {
    const pos = t * (nodes.length - 1);
    const idx = Math.floor(pos);
    const frac = pos - idx;
    if (idx >= nodes.length - 1) return parseColorToRgb(nodes[nodes.length - 1].color);
    
    const c1 = parseColorToRgb(nodes[idx].color);
    const c2 = parseColorToRgb(nodes[idx + 1].color);
    return {
      r: Math.round(c1.r + (c2.r - c1.r) * frac),
      g: Math.round(c1.g + (c2.g - c1.g) * frac),
      b: Math.round(c1.b + (c2.b - c1.b) * frac),
    };
  }

  const hue = getAmbientHueForPosition(t, settings.ambientColors);
  return parseColorToRgb(`hsl(${hue}, 90%, 60%)`);
}

/* ─── Catmull-Rom spline for smooth EQ curve ─────────────────────────── */
function catmullRom(pts: [number, number][], tension = 0.38): string {
  if (pts.length < 2) return "";
  let d = `M ${pts[0][0]},${pts[0][1]}`;
  for (let i = 0; i < pts.length - 1; i++) {
    const p0 = pts[Math.max(0, i - 1)];
    const p1 = pts[i];
    const p2 = pts[i + 1];
    const p3 = pts[Math.min(pts.length - 1, i + 2)];
    d += ` C ${p1[0] + (p2[0]-p0[0])*tension},${p1[1] + (p2[1]-p0[1])*tension} ${p2[0] - (p3[0]-p1[0])*tension},${p2[1] - (p3[1]-p1[1])*tension} ${p2[0]},${p2[1]}`;
  }
  return d;
}

export function AudioEQ({ eqGains, setEqBand, setAllEqBands, onOpenVisuals, trackTitle, trackArtist, currentTime, duration, isPlaying = false, getPosition }: AudioEQProps) {
  const { settings } = useSettings();
  const pageVisible = usePageVisible();
  const { dataRef } = useVisualizer();

  const tabsId = useId();
  const [activeTab, setActiveTab] = useState<'lyrics' | 'eq'>('lyrics');

  const [svgNode, setSvgNode] = useState<SVGSVGElement | null>(null);
  const [canvasNode, setCanvasNode] = useState<HTMLCanvasElement | null>(null);
  
  const rafRef      = useRef<number>(0);
  const smoothedRef = useRef<Float32Array>(new Float32Array(VIS_BARS).fill(0));
  const logMapRef   = useRef<Array<[number, number]> | null>(null);
  const lastFftBinsRef = useRef<number>(0);

  const [svgSize, setSvgSize] = useState({ w: 600, h: 180 });
  const [dragging, setDragging] = useState<number | null>(null);
  const [hovering, setHovering] = useState<number | null>(null);

  /* Helper to broadcast EQ updates over socket for multi-device sync */
  const emitEqSync = useCallback((gains: number[]) => {
    try {
      const socket = getSocket();
      if (socket && socket.connected && typeof window !== 'undefined') {
        const roomId = window.location.pathname.split('/room/')[1];
        if (roomId) {
          socket.emit('room:eqUpdate', { roomId, gains });
        }
      }
    } catch (e) {
      // Ignore socket sync error if uninitialized
    }
  }, []);

  /* Resize observer */
  useEffect(() => {
    if (!svgNode) return;
    const ro = new ResizeObserver(e => {
      for (const en of e) setSvgSize({ w: en.contentRect.width, h: en.contentRect.height });
    });
    ro.observe(svgNode);
    setSvgSize({ w: svgNode.clientWidth, h: svgNode.clientHeight });
    return () => ro.disconnect();
  }, [svgNode]);

  const { w, h } = svgSize;
  const PAD_L = 12;
  const PAD_R = 12;
  const PAD_T = 8;
  const PAD_B = 26;
  const plotW = w - PAD_L - PAD_R;
  const plotH = h - PAD_T - PAD_B;

  const gainToY = useCallback((g: number) =>
    PAD_T + plotH * (1 - (g - DB_MIN) / (DB_MAX - DB_MIN)), [plotH]);

  const yToGain = useCallback((y: number) => {
    const raw = DB_MAX - ((y - PAD_T) / plotH) * (DB_MAX - DB_MIN);
    return Math.round(Math.max(DB_MIN, Math.min(DB_MAX, raw)));
  }, [plotH]);

  const bandX = useCallback((i: number) =>
    PAD_L + (i / (BANDS.length - 1)) * plotW, [plotW]);

  const zeroY = gainToY(0);

  /* EQ spline control points (all 7 bands) */
  const pts: [number, number][] = useMemo(() =>
    BANDS.map((_, i) => [bandX(i), gainToY(eqGains[i] ?? 0)]),
    [eqGains, bandX, gainToY]
  );
  const curvePath = catmullRom(pts);

  /* ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
     Canvas: center-aligned logarithmic frequency bars reacting to song
     ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━ */
  useEffect(() => {
    if (!canvasNode) return;
    if (!pageVisible || !isPlaying || activeTab !== 'eq') {
      canvasNode.getContext('2d')?.clearRect(0, 0, canvasNode.width, canvasNode.height);
      smoothedRef.current.fill(0);
      return;
    }

    let lastFrame = 0;
    const ctx = canvasNode.getContext('2d');
    if (!ctx) return;

    const draw = (now: number) => {
      if (now - lastFrame < 1000 / 30 - 0.5) { rafRef.current = requestAnimationFrame(draw); return; }
      lastFrame = now;

      const dpr = Math.min(window.devicePixelRatio || 1, 1.5);
      const cw  = canvasNode.clientWidth;
      const ch  = canvasNode.clientHeight;
      if (canvasNode.width !== cw * dpr || canvasNode.height !== ch * dpr) {
        canvasNode.width  = cw * dpr;
        canvasNode.height = ch * dpr;
      }
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, cw, ch);

      const raw     = dataRef.current.rawAudioData;
      const playing = dataRef.current.isPlaying;
      const sm      = smoothedRef.current;

      // Build log-bin map lazily (and rebuild if analyser FFT size changes)
      const fftBins = raw ? raw.length : 512;
      if (!logMapRef.current || logMapRef.current.length !== VIS_BARS || lastFftBinsRef.current !== fftBins) {
        logMapRef.current = buildLogBinMap(VIS_BARS, fftBins, 48000);
        lastFftBinsRef.current = fftBins;
      }
      const logMap = logMapRef.current;

      // ── Aggregate FFT into 48 log bars + smooth ──────────────────────────
      for (let b = 0; b < VIS_BARS; b++) {
        const [lo, hi] = logMap[b];
        let maxVal = 0;
        let sum = 0;
        let count = 0;
        if (raw && playing) {
          for (let j = lo; j <= hi && j < raw.length; j++) {
            const v = raw[j] / 255;
            sum += v;
            if (v > maxVal) maxVal = v;
            count++;
          }
        }

        // Blend peak & average for snappy, responsive beat reaction
        const rawEnergy = count > 0 ? (sum / count) * 0.6 + maxVal * 0.4 : 0;

        // Exponential scaling: pushes down the "noise" and makes the loud beats pop.
        const target = rawEnergy > 0 ? Math.pow(rawEnergy, 1.8) * 0.95 : 0;

        // Tuned physics for the canvas now that API smoothing is turned down
        // Instant attack (0.65), smooth gravity decay (0.08)
        const speed = target > sm[b] ? 0.65 : 0.08;
        sm[b] += (target - sm[b]) * speed;
      }

      // ── Layout ────────────────────────────────────────────────────────
      const totalSlotW = (cw - PAD_L - PAD_R) / VIS_BARS;
      const barW       = Math.max(2, totalSlotW - BAR_GAP);
      const centerY    = PAD_T + (ch - PAD_T - PAD_B) * (1 - (0 - DB_MIN) / (DB_MAX - DB_MIN));
      const maxHalf    = (ch - PAD_T - PAD_B) * 0.46;

      // ── Draw bars ─────────────────────────────────────────────────────
      for (let b = 0; b < VIS_BARS; b++) {
        const energy = sm[b];
        if (energy < 0.001) continue;

        // EQ gain interpolated at this bar position
        const t       = b / (VIS_BARS - 1);
        const bandPos = t * (BANDS.length - 1);
        const bLo     = Math.floor(bandPos);
        const bHi     = Math.min(BANDS.length - 1, bLo + 1);
        const bFrac   = bandPos - bLo;
        const eqG     = (eqGains[bLo] ?? 0) * (1 - bFrac) + (eqGains[bHi] ?? 0) * bFrac;

        // EQ boost multiplier
        const eqMultiplier = 1 + (eqG / DB_MAX) * 0.5;
        const boosted = Math.min(0.9, Math.max(0, energy * eqMultiplier));
        const halfH   = boosted * maxHalf;

        if (halfH < 0.5) continue;

        const x = PAD_L + b * totalSlotW + (totalSlotW - barW) / 2;

        // Opacity alpha (no artificial edge-fade that kills the high frequency bars!)
        const alpha = Math.min(0.95, 0.45 + boosted * 0.5);

        // Color Adaptation: Lows -> Lows color, Mids -> Mids color, Highs -> Highs color
        const { r, g, b: bCol } = getBarRgbAtPosition(t, settings);

        // ── Upper half (above center) ──
        const topY = centerY - halfH;
        const gradUp = ctx.createLinearGradient(x, topY, x, centerY);
        gradUp.addColorStop(0,   `rgba(${r}, ${g}, ${bCol}, ${alpha})`);
        gradUp.addColorStop(0.7, `rgba(${Math.round(r * 0.8)}, ${Math.round(g * 0.8)}, ${Math.round(bCol * 0.8)}, ${alpha * 0.6})`);
        gradUp.addColorStop(1,   `rgba(${Math.round(r * 0.6)}, ${Math.round(g * 0.6)}, ${Math.round(bCol * 0.6)}, 0.05)`);
        ctx.beginPath();
        ctx.roundRect(x, topY, barW, halfH, [BAR_RADIUS, BAR_RADIUS, 0, 0]);
        ctx.fillStyle = gradUp;
        ctx.fill();

        // ── Lower half (below center, slightly varied for organic feel) ──
        const downH  = halfH * (0.82 + Math.sin(b * 0.9 + Date.now() * 0.0008) * 0.12);
        const gradDn = ctx.createLinearGradient(x, centerY, x, centerY + downH);
        gradDn.addColorStop(0,   `rgba(${Math.round(r * 0.6)}, ${Math.round(g * 0.6)}, ${Math.round(bCol * 0.6)}, 0.05)`);
        gradDn.addColorStop(0.3, `rgba(${Math.round(r * 0.8)}, ${Math.round(g * 0.8)}, ${Math.round(bCol * 0.8)}, ${alpha * 0.5})`);
        gradDn.addColorStop(1,   `rgba(${r}, ${g}, ${bCol}, ${alpha * 0.85})`);
        ctx.beginPath();
        ctx.roundRect(x, centerY, barW, downH, [0, 0, BAR_RADIUS, BAR_RADIUS]);
        ctx.fillStyle = gradDn;
        ctx.fill();
      }

      rafRef.current = requestAnimationFrame(draw);
    };

    rafRef.current = requestAnimationFrame(draw);
    return () => cancelAnimationFrame(rafRef.current);
  }, [canvasNode, eqGains, dataRef, settings, pageVisible, isPlaying, activeTab]);

  /* ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
     Drag interaction & Socket sync
     ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━ */
  const onDown = useCallback((e: React.PointerEvent, i: number) => {
    e.preventDefault();
    (e.target as Element).setPointerCapture(e.pointerId);
    setDragging(i);
  }, []);

  const onMove = useCallback((e: React.PointerEvent) => {
    if (dragging === null || !svgNode) return;
    const rect = svgNode.getBoundingClientRect();
    const gain = yToGain(e.clientY - rect.top);
    setEqBand(dragging, gain);

    // Sync over socket
    const newGains = [...eqGains];
    newGains[dragging] = gain;
    emitEqSync(newGains);
  }, [dragging, yToGain, setEqBand, eqGains, emitEqSync]);

  const onUp = useCallback(() => setDragging(null), []);

  /* Presets */
  const currentPreset = useMemo(() => {
    for (const [name, gains] of Object.entries(PRESETS)) {
      if (gains.every((g, i) => g === (eqGains[i] ?? 0))) return name;
    }
    return "Custom";
  }, [eqGains]);

  const applyPreset = useCallback((name: string) => {
    const p = PRESETS[name];
    if (!p) return;
    if (setAllEqBands) setAllEqBands(p);
    else p.forEach((g, i) => setEqBand(i, g));

    // Multi-device sync
    emitEqSync(p);
  }, [setEqBand, setAllEqBands, emitEqSync]);

  const resetFlat = useCallback(() => {
    const z = new Array(BANDS.length).fill(0);
    if (setAllEqBands) setAllEqBands(z);
    else z.forEach((_, i) => setEqBand(i, 0));

    // Multi-device sync
    emitEqSync(z);
  }, [setEqBand, setAllEqBands, emitEqSync]);

  const isModified = eqGains.some(g => g !== 0);

  const [isPresetOpen, setIsPresetOpen] = useState(false);
  const dropdownRef = useRef<HTMLDivElement>(null);

  // Close preset menu on outside click
  useEffect(() => {
    const handleClickOutside = (e: MouseEvent) => {
      if (dropdownRef.current && !dropdownRef.current.contains(e.target as Node)) {
        setIsPresetOpen(false);
      }
    };
    document.addEventListener("mousedown", handleClickOutside);
    return () => document.removeEventListener("mousedown", handleClickOutside);
  }, []);

  /* ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
     Render
     ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━ */
  return (
    <div className="w-full h-full min-h-0 flex flex-col relative select-none">

      {/* This header stays outside both the scroll area and the tab exit animation. */}
      <div className="mb-2 flex shrink-0 flex-wrap items-center justify-between gap-2">
      <div role="tablist" aria-label="Lyrics and equalizer"
        className="relative shrink-0 ml-auto flex items-center gap-1 bg-foreground/8 rounded-full p-1 border border-foreground/10 z-50"
        onKeyDown={event => {
          if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
          event.preventDefault();
          const tab = event.key === 'Home' ? 'lyrics' : event.key === 'End' ? 'eq' : activeTab === 'lyrics' ? 'eq' : 'lyrics';
          setActiveTab(tab);
          document.getElementById(tabsId + '-' + tab)?.focus();
        }}>

        <button
          type="button" role="tab" id={tabsId + '-lyrics'}
          aria-label="Lyrics" aria-controls={tabsId + '-panel'}
          aria-selected={activeTab === 'lyrics'} tabIndex={activeTab === 'lyrics' ? 0 : -1}
          onClick={() => setActiveTab('lyrics')}
          className={cn(
            "flex items-center justify-center w-11 h-11 md:w-8 md:h-8 rounded-full transition-all focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-foreground",
            activeTab === 'lyrics'
              ? "bg-foreground text-background shadow-sm"
              : "text-foreground/50 hover:text-foreground/80"
          )}
          title="Lyrics"
        >
          <Mic2 className="w-4 h-4" />
        </button>
        <button
          type="button" role="tab" id={tabsId + '-eq'}
          aria-label="Equalizer" aria-controls={tabsId + '-panel'}
          aria-selected={activeTab === 'eq'} tabIndex={activeTab === 'eq' ? 0 : -1}
          onClick={() => setActiveTab('eq')}
          className={cn(
            "flex items-center justify-center w-11 h-11 md:w-8 md:h-8 rounded-full transition-all focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-foreground",
            activeTab === 'eq'
              ? "bg-foreground text-background shadow-sm"
              : "text-foreground/50 hover:text-foreground/80"
          )}
          title="EQ"
        >
          <SlidersHorizontal className="w-4 h-4" />
        </button>
      </div>
      </div>

      {/* ── Header ─────────────────────────────────────────────────────── */}
      <div className={cn("items-center justify-end mb-1.5 shrink-0 gap-1.5 relative z-40", activeTab === "eq" ? "flex" : "hidden")}>

        {activeTab === 'eq' && (
          <div className="flex items-center gap-1.5 min-w-0 flex-1">
            {/* Custom Compact Glassmorphic Preset Dropdown */}
            <div ref={dropdownRef} className="relative shrink-0 z-50">
            <button
              type="button"
              onClick={() => setIsPresetOpen(!isPresetOpen)}
              className="bg-foreground/10 border border-foreground/15 text-foreground/90 text-[10px] sm:text-xs font-bold px-2.5 h-6 rounded-full outline-none cursor-pointer hover:bg-foreground/20 active:scale-95 transition-all flex items-center gap-1 shadow-sm"
            >
              <span className="truncate max-w-21.25 xs:max-w-none">{currentPreset}</span>
              <ChevronDown className={cn("w-3 h-3 text-foreground/50 transition-transform duration-200", isPresetOpen && "rotate-180")} />
            </button>

            <AnimatePresence>
              {isPresetOpen && (
                <motion.div
                  initial={{ opacity: 0, y: -4, scale: 0.95 }}
                  animate={{ opacity: 1, y: 0, scale: 1 }}
                  exit={{ opacity: 0, y: -4, scale: 0.95 }}
                  transition={{ duration: 0.15, ease: "easeOut" }}
                  className="absolute left-0 top-full mt-1.5 w-40 bg-zinc-900/95 backdrop-blur-2xl border border-white/15 rounded-xl shadow-2xl p-1 z-100 max-h-56 overflow-y-auto custom-scrollbar flex flex-col gap-0.5"
                >
                  {Object.keys(PRESETS).map(p => {
                    const isSelected = currentPreset === p;
                    return (
                      <button
                        key={p}
                        type="button"
                        onClick={() => {
                          applyPreset(p);
                          setIsPresetOpen(false);
                        }}
                        className={cn(
                          "w-full text-left px-2.5 py-1.5 rounded-lg text-[10px] font-extrabold tracking-wider uppercase transition-all flex items-center justify-between cursor-pointer",
                          isSelected
                            ? "bg-white/15 text-white border border-white/25"
                            : "text-white/80 hover:bg-white/10 hover:text-white border border-transparent"
                        )}
                      >
                        <span className="truncate">{p}</span>
                        {isSelected && <Check className="w-3 h-3 text-white shrink-0 ml-1" />}
                      </button>
                    );
                  })}
                </motion.div>
              )}
            </AnimatePresence>
          </div>

          {activeTab === 'eq' && isModified && (
            <button onClick={resetFlat} title="Reset to Flat"
              className="w-6 h-6 rounded-full bg-foreground/8 border border-foreground/10 hover:bg-foreground/20 text-foreground/50 hover:text-foreground transition-all flex items-center justify-center cursor-pointer shrink-0">
              <RotateCcw className="w-3 h-3" />
            </button>
          )}
        </div>
        )}

        <div className="flex items-center gap-1 shrink-0">
          {onOpenVisuals && (
            <HoverExpandPill
              icon={Settings}
              label="Visuals"
              onClick={onOpenVisuals}
              title="Open Visuals Studio"
            />
          )}
        </div>
      </div>

      {/* ── Tab content ───────────────────────────────────────────────── */}
      <AnimatePresence mode="wait">
        {activeTab === 'lyrics' ? (
          <motion.div
            key="lyrics"
            role="tabpanel" id={tabsId + "-panel"} aria-labelledby={tabsId + "-lyrics"}
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={{ duration: 0.3 }}
            className="flex-1 min-h-0 flex flex-col w-full h-full"
          >
            <SyncedLyrics
              title={trackTitle ?? null}
              artist={trackArtist ?? null}
              currentTime={currentTime ?? 0}
              duration={duration}
              dataRef={dataRef}
              getPosition={getPosition}
            />
          </motion.div>
        ) : (
          <motion.div
            key="eq"
            role="tabpanel" id={tabsId + "-panel"} aria-labelledby={tabsId + "-eq"}
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={{ duration: 0.3 }}
            className="flex-1 min-h-0 flex flex-col w-full h-full"
          >
      <div className="flex-1 min-h-0 relative rounded-2xl overflow-hidden bg-foreground/5 dark:bg-black/30 border border-foreground/10 dark:border-white/5">

        {/* Canvas: center-aligned frequency bars */}
        <canvas
          ref={setCanvasNode}
          className="absolute inset-0 w-full h-full pointer-events-none"
          style={{ zIndex: 0 }}
        />

        {/* SVG: EQ curve + handles */}
        <svg
          ref={setSvgNode}
          className="absolute inset-0 w-full h-full"
          style={{ cursor: dragging !== null ? "grabbing" : "default", touchAction: "none", zIndex: 1 }}
          onPointerMove={onMove}
          onPointerUp={onUp}
          onPointerLeave={onUp}
        >
          <defs>
            {/* Yellow curve glow */}
            <filter id="eq-glow" x="-10%" y="-30%" width="120%" height="160%">
              <feGaussianBlur stdDeviation="3.5" result="blur" />
              <feMerge><feMergeNode in="blur" /><feMergeNode in="SourceGraphic" /></feMerge>
            </filter>
            {/* Handle glow */}
            <filter id="handle-glow" x="-80%" y="-80%" width="260%" height="260%">
              <feGaussianBlur stdDeviation="5" result="blur" />
              <feMerge><feMergeNode in="blur" /><feMergeNode in="SourceGraphic" /></feMerge>
            </filter>
          </defs>

          {/* Subtle center line */}
          <line x1={PAD_L} y1={zeroY} x2={w - PAD_R} y2={zeroY}
            stroke="currentColor" className="text-foreground/10" strokeWidth={1} />

          {/* Dashed vertical guide lines at LOW / MID / HIGH */}
          {ANCHOR_IDX.map(i => {
            const x = bandX(i);
            return (
              <line key={`guide-${i}`}
                x1={x} y1={PAD_T + 4}
                x2={x} y2={h - PAD_B}
                stroke="currentColor" className="text-foreground/20"
                strokeWidth={1}
                strokeDasharray="4 5" />
            );
          })}

          {/* Yellow EQ curve — NO fill, just the stroke + glow */}
          {curvePath && (
            <path d={curvePath} fill="none"
              stroke="#f5c842"
              strokeWidth={2.8}
              strokeLinecap="round"
              strokeLinejoin="round"
              filter="url(#eq-glow)"
              opacity={0.95} />
          )}

          {/* Handles: 3 large anchors (LOW/MID/HIGH) + 4 small intermediate */}
          {BANDS.map((band, i) => {
            const x      = bandX(i);
            const y      = pts[i]?.[1] ?? zeroY;
            const gain   = eqGains[i] ?? 0;
            const anchor = ANCHOR_IDX.includes(i);
            const isDrag = dragging === i;
            const isHov  = hovering === i;
            const active = isDrag || isHov;

            const R = anchor
              ? isDrag ? 11 : active ? 10 : 9
              : active ? 4.5 : 3.5;

            const fill = active
              ? anchor ? "#f5c842" : "hsl(185, 95%, 65%)"
              : anchor
                ? gain !== 0 ? "#f5c842" : "rgba(245,200,66,0.75)"
                : "rgba(0,229,255,0.4)";

            return (
              <g key={i}>
                {/* Anchor glow aura */}
                {anchor && active && (
                  <circle cx={x} cy={y} r={24}
                    fill="#f5c842" opacity={0.06}
                    filter="url(#handle-glow)" />
                )}

                {/* Handle circle */}
                <circle
                  cx={x} cy={y} r={R}
                  fill={fill}
                  stroke="currentColor" className={anchor ? "text-foreground/50" : "text-foreground/15"}
                  strokeWidth={anchor ? 2 : 1}
                  style={{
                    cursor: isDrag ? "grabbing" : anchor ? "grab" : "ns-resize",
                    transition: "r 0.1s ease, fill 0.12s ease",
                  }}
                  onPointerDown={e => onDown(e, i)}
                  onPointerEnter={() => setHovering(i)}
                  onPointerLeave={() => { if (dragging !== i) setHovering(null); }}
                />

                {/* Inner white dot on anchors */}
                {anchor && (
                  <circle cx={x} cy={y} r={2.5}
                    fill="currentColor" className="text-foreground"
                    style={{ pointerEvents: "none" }} />
                )}

                {/* Gain label on anchors */}
                {anchor && (gain !== 0 || active) && (
                  <text
                    x={x} y={gain >= 0 ? y - 15 : y + 22}
                    textAnchor="middle" fontSize="9"
                    fill="#f5c842" fontWeight="800"
                    fontFamily="var(--font-mono,monospace)">
                    {gain > 0 ? `+${gain}` : gain}
                  </text>
                )}

                {/* LOW / MID / HIGH label */}
                {band.label && (
                  <text
                    x={x} y={h - PAD_B + 12}
                    textAnchor="middle" fontSize="8"
                    fill={active ? "#f5c842" : "currentColor"}
                    className={active ? "" : "text-foreground/60"}
                    fontWeight="800" letterSpacing="1.5"
                    fontFamily="var(--font-sans,sans-serif)"
                    style={{ transition: "fill 0.15s" }}>
                    {band.label}
                  </text>
                )}
                {/* Frequency axis label */}
                <text
                  x={x} y={h - PAD_B + (band.label ? 22 : 17)}
                  textAnchor="middle" fontSize="7.5"
                  fill="currentColor" className={active ? "text-foreground/90" : "text-foreground/50"}
                  fontWeight="700" letterSpacing="0.5"
                  fontFamily="var(--font-mono,monospace)"
                  style={{ transition: "fill 0.15s" }}>
                  {band.freq >= 1000 ? `${band.freq / 1000}k` : band.freq}
                </text>
              </g>
            );
          })}
        </svg>
          </div>
        </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}
