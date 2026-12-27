"use client";

import { motion, AnimatePresence, useReducedMotion } from "framer-motion";
import { usePathname } from "next/navigation";
import dynamic from 'next/dynamic';
import {
  Disc, Pause, Play, SkipForward, SkipBack, Upload,
  Loader2, RotateCw, AlertTriangle, Activity,
  ChevronLeft, Search, FastForward, Rewind, LogOut, Users,
  Radio, Volume2, VolumeX, UserPlus, Send, LayoutGrid, MessageSquare, Compass
} from "lucide-react";
import { expandedPanelSize, EXTENDED_ACTIVITY_HEIGHT, EXTENDED_PLAYER_HEIGHT, showBackgroundProgress } from './layout';
import Link from "next/link";
import { useLayoutEffect, useEffect, useRef, useState, useCallback, useMemo, useReducer } from "react";
import { useAuth } from "../../context/AuthContext";
import { isStreamTrack } from '../../lib/catalogStream';
import { useAudio } from "../../context/AudioContext";

import { useUpload } from "../../context/UploadContext";
import { JoinRequest, type TrackActivity } from "../../lib/types";
import { getSocket } from "../../lib/socket";
import { roomsApi, usersApi } from "../../lib/api";
import { ytId } from "../../lib/youtube";
import { formatTime } from "../../hooks/useAudioPlayer";
import { ThemeToggle } from "../ThemeToggle";
import { useSyncInfo } from "../../context/SyncContext";
import { useNetworkStats, qualityColor } from "../../hooks/useNetworkStats";
const SearchTab = dynamic(() => import('../room/SearchTab').then(module => module.SearchTab), {
  loading: () => <div className="p-4 text-sm text-foreground/60">Loading library…</div>,
});
import { useSettings } from "../../hooks/useSettings";
import { cn } from "../../lib/utils";
import { trackCacheKey } from "../../lib/trackIdentity";
import { INITIAL_ISLAND, islandReducer, islandView, playbackActivity, type IslandActivity, type IslandView } from './state';
import { useIslandDock, useIslandSize, useIslandViewport } from './useDock';

// ─────────────────────────────────────────────────────────
// Constants
// ─────────────────────────────────────────────────────────

const SPRING = {
  type: "spring" as const,
  stiffness: 140,
  damping: 18,
  mass: 0.9,
};

const EASE_OUT = [0.32, 0.72, 0, 1] as [number, number, number, number];
const EASE_IN = [0.4, 0, 1, 1] as [number, number, number, number];

// A critically damped shape change expands width and height together without
// overshooting or pausing at the extended-pill size.
const SHAPE_SPRING = {
  type: "spring" as const,
  stiffness: 360,
  damping: 38,
  mass: 1,
};

// Content appears as the shape opens, with no exit wait or delayed entrance.
const contentMorph = (reduce: boolean) =>
  ({
    initial: { opacity: 0 },
    animate: { opacity: 1 },
    exit: { opacity: 0, transition: { duration: reduce ? 0.1 : 0.08 } },
    transition: { duration: reduce ? 0.1 : 0.18, ease: EASE_OUT },
  });

const COMPACT_HEIGHT = 44;
// Extended grows while syncing: the sync bar adds a label row that clips at 44.
// 62 = title (14) + gap (6) + label row (13) + gap (6) + bar (4) + py-2 (16).

// Secondary island — the detached circle iOS shows beside the pill when a
// second activity is live. Ring geometry is derived so the size is one knob.
const SECONDARY_SIZE = 40;
const SECONDARY_GAP = 8;
const SECONDARY_R = 17;
const SECONDARY_C = 2 * Math.PI * SECONDARY_R;

// Island accent — one flat colour per theme. No gradients anywhere in the
// island: progress fills, loading beams and badges all use this single hex.
const GLOW_HEX: Record<string, string> = {
  violet: "#a855f7",
  cyan: "#06b6d4",
  emerald: "#10b981",
  amber: "#f59e0b",
  dark: "#d4d4d4",
  none: "#d4d4d4",
};
const STUCK_HEX = "#f59e0b";

function useIslandAccent() {
  const { settings } = useSettings();
  return GLOW_HEX[settings.islandCustomizer?.glowColor || "none"] ?? GLOW_HEX.none;
}

// Room island states
type IslandState = IslandView;
type IslandTab = "player" | "network" | "search" | "requests" | "deviceInfo" | "invite";

// ─────────────────────────────────────────────────────────
// Helpers
// ─────────────────────────────────────────────────────────

const globalYtTitleCache = new Map<string, string>();

function cleanTrackTitle(title: string | null | undefined): string {
  if (!title) return "Unknown Track";
  let fileName = title.split('/').pop() ?? '';
  fileName = fileName.split('?')[0];

  // Remove file extension
  fileName = fileName.replace(/\.[^.]+$/, '');

  // Strip trailing timestamps (e.g. _1785136544031 or " 1785136544031")
  fileName = fileName.replace(/[_\s]+\d{10,13}$/, '');

  // Strip leading numeric prefix followed by separator (e.g. 1785136544031_MySong -> MySong)
  fileName = fileName.replace(/^\d+[_-\s]*/, '');

  // Replace underscores with spaces
  fileName = fileName.replace(/_/g, ' ').trim();

  // If the result is a raw 11-char YouTube ID (e.g., "LPnDCTqW7zw")
  const extractedYtId = ytId(fileName);
  if (extractedYtId && !/^[a-zA-Z]{11}$/.test(extractedYtId)) {
    const id = extractedYtId;
    if (globalYtTitleCache.has(id)) {
      return globalYtTitleCache.get(id)!;
    }
    if (typeof window !== "undefined") {
      fetch(`https://www.youtube.com/oembed?url=https://www.youtube.com/watch?v=${id}&format=json`)
        .then(res => res.ok ? res.json() : null)
        .then(data => {
          if (data && data.title) {
            globalYtTitleCache.set(id, data.title);
          }
        })
        .catch(() => {});
    }
    return "YouTube Track";
  }

  return fileName || 'Unknown Track';
}

function IslandArtwork({ src }: { src: string }) {
  const [broken, setBroken] = useState(false);
  return broken ? <Disc aria-hidden className="size-1/2 text-white/65" />
    : <img alt="" src={src} draggable={false} onError={() => setBroken(true)}
        className="size-full object-cover select-none pointer-events-none" />;
}

function getTrackThumbnail(trackUrl: string | undefined | null, quality: 'hq' | 'mq' = 'mq'): string | null {
  if (!trackUrl) return null;
  const customThumbMatch = trackUrl.match(/[?&]thumb=([^&]+)/);
  if (customThumbMatch) return decodeURIComponent(customThumbMatch[1]);

  const id = ytId(trackUrl);
  if (id) {
    return `https://i.ytimg.com/vi/${id}/${quality === 'hq' ? 'hqdefault' : 'mqdefault'}.jpg`;
  }
  return null;
}

// ─────────────────────────────────────────────────────────
// AudioBars
// ─────────────────────────────────────────────────────────

import { AudioBars } from "./AudioBars";
import { SyncBeatsLogo } from "../brand/SyncBeatsLogo";

// ─────────────────────────────────────────────────────────
// CompactProgressBar
// ─────────────────────────────────────────────────────────

const CompactProgressBar = ({ isPlaying, isVisible = true }: { isPlaying: boolean; isVisible?: boolean }) => {
  const barRef = useRef<HTMLDivElement>(null);
  const curRef = useRef<HTMLSpanElement>(null);
  const durRef = useRef<HTMLSpanElement>(null);
  const audio = useAudio();

  useEffect(() => {
    let rafId: number;
    const tick = () => {
      const pos = audio.getTruePosition();
      const dur = Math.max(1, audio.duration);
      const progress = Math.min(1, pos / dur);
      if (barRef.current) barRef.current.style.width = `${progress * 100}%`;
      // textContent, not state — this runs every frame.
      if (curRef.current) curRef.current.textContent = formatTime(pos);
      if (durRef.current) durRef.current.textContent = formatTime(audio.duration);
      if (isPlaying && isVisible) rafId = requestAnimationFrame(tick);
    };
    tick();
    if (isPlaying && isVisible) rafId = requestAnimationFrame(tick);
    return () => { if (rafId) cancelAnimationFrame(rafId); };
  }, [isPlaying, audio, isVisible]);

  // Times flank the bar rather than sitting under it: the extended pill has
  // ~15px left under the title, and leading-none keeps the 9px text at 9px
  // (arbitrary text-[9px] otherwise inherits leading-normal and clips).
  return (
    <div className="flex items-center gap-1.5 w-full mt-1 shrink-0">
      <span ref={curRef} className="text-[9px] font-bold leading-none tabular-nums text-white/50 shrink-0">00:00</span>
      <div className="flex-1 min-w-0 h-0.75 bg-white/15 rounded-full overflow-hidden">
        <div ref={barRef} className="h-full bg-white/80 rounded-full"
          style={{ width: "0%", transition: isPlaying ? "none" : "width 200ms ease" }} />
      </div>
      <span ref={durRef} className="text-[9px] font-bold leading-none tabular-nums text-white/40 shrink-0">00:00</span>
    </div>
  );
};

// ─────────────────────────────────────────────────────────
// SyncProgressBar — for Extended state
// Shows combined buffering / seeding / syncing progress
// ─────────────────────────────────────────────────────────

const SyncProgressBar = ({
  activity,
  isStuck,
  onSkip,
}: {
  activity: IslandActivity;
  isStuck?: boolean;
  onSkip?: () => void;
}) => {
  const accent = "#d4d4d4";
  const progress = activity.progress;
  const label = isStuck ? 'Taking longer · tap to skip' : activity.label;

  const canSkip = !!(isStuck && onSkip);

  return (
    <div
      className={cn('flex', 'flex-col', 'justify-center', 'gap-1.5', 'w-full', canSkip && 'cursor-pointer pointer-events-auto')}
      onPointerDown={canSkip ? e => e.stopPropagation() : undefined}
      onClick={canSkip ? e => { e.stopPropagation(); onSkip!(); } : undefined}
      title={canSkip ? "Track is stuck. Tap to skip." : undefined}
    >
      <div className="flex items-center justify-between gap-2">
        <span
          className="text-[9px] font-semibold flex items-center gap-1 min-w-0"
          style={{ color: isStuck ? STUCK_HEX : "rgba(255,255,255,0.45)" }}
        >
          {isStuck && <AlertTriangle className="w-3 h-3 shrink-0 animate-bounce" />}
          <span className="truncate">{label}</span>
        </span>
        <span
          className="text-[10px] font-black tabular-nums shrink-0"
          style={{ color: isStuck ? STUCK_HEX : "rgba(255,255,255,0.6)" }}
        >
          {progress == null ? '…' : `${progress}%`}
        </span>
      </div>
      <div className="w-full h-1 rounded-full bg-white/15 overflow-hidden" role="progressbar" aria-label={activity.label} aria-valuenow={progress ?? undefined} aria-valuemin={0} aria-valuemax={100}>
        <div
          className={cn('h-full', 'rounded-full', 'transition-[width]', 'duration-300', 'ease-out', isStuck && 'animate-pulse')}
          style={{ width: progress == null ? '35%' : `${progress}%`, backgroundColor: isStuck ? STUCK_HEX : accent }}
        />
      </div>
    </div>
  );
};

// ─────────────────────────────────────────────────────────
// RealtimeProgressBar
// ─────────────────────────────────────────────────────────

const RealtimeProgressBar = ({
  duration, onSeek, isPlaying, isVisible = true,
}: {
  duration: number;
  onSeek: (pos: number) => void;
  isPlaying: boolean;
  isVisible?: boolean;
}) => {
  const barRef = useRef<HTMLDivElement>(null);
  const handleRef = useRef<HTMLDivElement>(null);
  const leftTimeRef = useRef<HTMLSpanElement>(null);
  const rightTimeRef = useRef<HTMLSpanElement>(null);
  const audio = useAudio();

  useEffect(() => {
    let rafId: number;
    const tick = () => {
      const pos = audio.getTruePosition();
      const dur = Math.max(1, duration || audio.duration);
      const progress = Math.min(1, pos / dur);
      if (barRef.current) barRef.current.style.width = `${progress * 100}%`;
      if (handleRef.current) handleRef.current.style.left = `calc(${progress * 100}% - 6px)`;
      if (leftTimeRef.current) leftTimeRef.current.textContent = formatTime(pos);
      if (rightTimeRef.current) rightTimeRef.current.textContent = "-" + formatTime(Math.max(0, dur - pos));
      if (isPlaying && isVisible) rafId = requestAnimationFrame(tick);
    };
    tick();
    if (isPlaying && isVisible) rafId = requestAnimationFrame(tick);
    return () => { if (rafId) cancelAnimationFrame(rafId); };
  }, [isPlaying, duration, audio, isVisible]);

  return (
    <div className="flex items-center gap-2.5 sm:gap-3 w-full mt-0.5">
      <span ref={leftTimeRef} className="text-[11px] sm:text-[12px] font-medium text-white/50 font-mono w-9 text-right select-none pointer-events-none">0:00</span>
      <div className="relative flex-1 h-6 flex items-center cursor-pointer group"
        onClick={e => {
          e.stopPropagation();
          const rect = e.currentTarget.getBoundingClientRect();
          const p = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
          onSeek(p * duration);
        }}>
        <div className="absolute w-full h-1.5 rounded-full bg-white/10 overflow-hidden">
          <div ref={barRef} className="h-full bg-white/80 rounded-full" style={{ width: "0%", transition: isPlaying ? "none" : "width 200ms ease" }} />
        </div>
        <div ref={handleRef} className="absolute w-3 h-3 rounded-full bg-white shadow-lg opacity-0 group-hover:opacity-100 transition-opacity" style={{ left: "-6px" }} />
      </div>
      <span ref={rightTimeRef} className="text-[11px] sm:text-[12px] font-medium text-white/50 font-mono w-9 text-left select-none pointer-events-none">-0:00</span>
    </div>
  );
};

// ─────────────────────────────────────────────────────────
// tabVariants
// ─────────────────────────────────────────────────────────

const tabVariants = {
  enter: (direction: number) => ({ x: direction === 0 ? 0 : direction > 0 ? "100%" : "-100%", opacity: 0, filter: "blur(4px)" }),
  center: { x: 0, opacity: 1, filter: "blur(0px)" },
  exit: (direction: number) => ({ x: direction === 0 ? 0 : direction < 0 ? "100%" : "-100%", opacity: 0, filter: "blur(4px)" }),
};

// ─────────────────────────────────────────────────────────
// PlayerTab (expanded state)
// ─────────────────────────────────────────────────────────

const PlayerTab = ({
  effectivePlaying, trackTitle, trackUrl, isReady, error, downloadProgress, loadingAudio, playback, retryIn,
  duration, onToggle, onNext, onPrev, onSeek,
  onTabChange, isRoom, roomParticipants, pendingRequestsCount, isHost, isPrivate,
  isVisible = true,
}: any) => {
  const isYt = !!trackUrl?.startsWith("youtube:") || !!trackUrl?.startsWith("ws-p2p:yt:");
  const thumbnailUrl = getTrackThumbnail(trackUrl, 'hq');
  const trackInitials = cleanTrackTitle(trackTitle).substring(0, 2).toUpperCase();

  const isRoomReady = isRoom && roomParticipants ? roomParticipants.every((p: any) => p.isReady || p.isBlocked) : true;
  const loadingParticipants = isRoom && roomParticipants ? roomParticipants.filter((p: any) => !p.isReady && !p.isBlocked) : [];

  return (
    <div className="relative w-full flex flex-col px-4 sm:px-6 py-4 gap-3 sm:gap-4">
      {/* Track header */}
      <div className="flex items-start gap-3 sm:gap-3.5 w-full">
        <div className={`flex items-center justify-center shrink-0 border overflow-hidden w-13 h-13 sm:w-15 sm:h-15 rounded-[12px] shadow-lg ${
          thumbnailUrl ? "border-white/20" : isYt ? "bg-[#FF0000]/10 border-[#FF0000]/20" : "bg-white/10 border-white/10"
        }`}>
          {thumbnailUrl
            ? <IslandArtwork key={thumbnailUrl} src={thumbnailUrl} />
            : <span className="text-lg sm:text-xl font-black text-white/80 select-none">{trackInitials}</span>}
        </div>

        <div className="flex flex-col justify-center flex-1 min-w-0 pt-0.5">
          <div className="font-bold text-white text-[16px] sm:text-[17px] truncate leading-tight tracking-tight">
            {cleanTrackTitle(trackTitle)}
          </div>
          <div role="status" className={cn("mt-1 text-xs leading-4", error ? "text-amber-200" : "text-white/65")}>
            {playback?.label || (effectivePlaying ? "Playing" : isReady ? "Ready to play" : "Preparing audio")}
          </div>
          {!error && isReady && loadingParticipants.length > 0 && !playback && (
            <p className="mt-1 text-[11px] text-white/50">{loadingParticipants.length} {loadingParticipants.length === 1 ? 'device is' : 'devices are'} preparing audio</p>
          )}
        </div>
        {!playback && <AudioBars isPlaying={effectivePlaying} isSmall={false} isVisible={isVisible} />}
      </div>

      {error ? (
        <div className="flex gap-2">
          <button type="button" onClick={onToggle} disabled={retryIn > 0} className="flex-1 h-11 rounded-full bg-white text-black text-sm font-semibold disabled:bg-white/20 disabled:text-white/75">
            {retryIn ? `Retry in ${retryIn}s` : 'Retry'}
          </button>
          <button type="button" onClick={onNext} className="flex-1 h-11 rounded-full bg-white/10 text-white text-sm font-semibold">Skip</button>
        </div>
      ) : playback ? null : !isReady || !isRoomReady ? (
        <SyncProgressBar activity={{
          id: 'player-preparation', status: 'active',
          label: !isReady ? 'Preparing audio' : 'Waiting for devices',
          progress: !isReady && downloadProgress > 0 ? downloadProgress : null,
        }} />
      ) : <RealtimeProgressBar duration={duration} onSeek={onSeek} isPlaying={effectivePlaying} isVisible={isVisible} />}

      {isRoom && isHost && isPrivate && pendingRequestsCount > 0 && (
        <button type="button" onClick={() => onTabChange('requests')} className="flex h-9 items-center justify-center gap-2 rounded-xl bg-white/5 px-3 text-xs text-white/70 hover:bg-white/10">
          <Users className="h-4 w-4" /> Join requests ({pendingRequestsCount})
        </button>
      )}

      {/* Controls */}
      <div className="grid grid-cols-[40px_minmax(0,1fr)_40px] items-center w-full gap-1">
        <div className="flex items-center justify-center">
          <button type="button" aria-label="Network health" onClick={e => { e.stopPropagation(); onTabChange("network"); }} className="p-1 sm:p-2 rounded-full transition-colors pointer-events-auto active:scale-95">
            <Activity className="w-5 h-5 sm:w-6 sm:h-6 text-white/50 hover:text-white hover:cursor-pointer hover:scale-105 transition-colors" />
          </button>

        </div>

        <div className="flex min-w-0 items-center justify-center gap-1 sm:gap-3">
          <button type="button" aria-label="Previous track" onClick={e => { e.stopPropagation(); onPrev(e); }} className="p-1 sm:p-2 rounded-full transition-colors pointer-events-auto active:scale-95">
            <SkipBack className="w-6 h-6 sm:w-7 sm:h-7 text-white" fill="currentColor" />
          </button>
          {!error && (<button type="button" aria-busy={loadingAudio} aria-label={loadingAudio ? "Loading audio" : effectivePlaying ? "Pause" : "Play"} onClick={e => { e.stopPropagation(); onToggle(e); }} className="p-1 sm:p-2 rounded-full transition-colors pointer-events-auto active:scale-95">
            {loadingAudio ? <Loader2 aria-hidden="true" className="w-8 h-8 sm:w-9 sm:h-9 text-white motion-safe:animate-spin" /> : effectivePlaying
              ? <Pause className="w-8 h-8 sm:w-9 sm:h-9 text-white" fill="currentColor" />
              : <Play className="w-8 h-8 sm:w-9 sm:h-9 ml-1 text-white" fill="currentColor" />}
          </button>)}
          <button type="button" aria-label="Next track" onClick={e => { e.stopPropagation(); onNext(e); }} className="p-1 sm:p-2 rounded-full transition-colors pointer-events-auto active:scale-95">
            <SkipForward className="w-6 h-6 sm:w-7 sm:h-7 text-white" fill="currentColor" />
          </button>
        </div>

        <div className="flex items-center gap-1 sm:gap-2">
          <button type="button" aria-label="Search tracks" onClick={e => { e.stopPropagation(); onTabChange("search"); }} className="p-1 sm:p-2 rounded-full transition-colors pointer-events-auto active:scale-95">
            <Search className="w-5 h-5 sm:w-6 sm:h-6 text-white/50 hover:text-white hover:cursor-pointer hover:scale-105 transition-colors" />
          </button>
        </div>
      </div>
    </div>
  );
};

// ─────────────────────────────────────────────────────────
// NetworkTab
// ─────────────────────────────────────────────────────────

const NetworkTab = ({ onBack, netStats, audio }: { onBack: () => void; netStats: any; audio: any }) => {
  const history = netStats.history || [];
  const maxLat = Math.max(...history.map((h: any) => h.latency), 100);
  const accent = useIslandAccent();

  return (
    <div className="relative w-full flex flex-col px-5 sm:px-6 pt-4 pb-5">
      {/* Header */}
      <div className="flex items-center gap-3 mb-6 shrink-0">
        <button type="button" aria-label="Back to player" onClick={e => { e.stopPropagation(); onBack(); }} className="p-2 -ml-2 rounded-full hover:bg-white/10 text-white/50 hover:text-white transition-colors pointer-events-auto">
          <ChevronLeft className="w-6 h-6" />
        </button>
        <h3 className="text-white font-bold ">Network Health</h3>
      </div>
      <div className="flex-1 flex flex-col gap-4">
        <div className="flex justify-between items-end">
          <div className="flex flex-col">
            <span className="text-white/50 text-xs font-bold ">Latency</span>
            <span className="text-white font-black text-3xl" style={{ color: qualityColor(netStats.quality) }}>
              {Math.round(netStats.latency || 0)}<span className="text-lg text-white/50 ml-1">ms</span>
            </span>
          </div>
          <div className="flex flex-col items-end gap-0.5">
            <span className="text-white/50 text-xs font-bold ">Jitter</span>
            <span className="text-white font-bold text-xl">{Math.round(netStats.jitter || 0)}ms</span>
          </div>
        </div>
        <div className="w-full h-24 bg-white/5 rounded-xl border border-white/10 p-2 flex items-end gap-0.5">
          {history.slice(-40).map((s: any, i: number) => {
            const hPct = Math.max(5, (s.latency / maxLat) * 100);
            return <div key={i} className="flex-1 bg-white/40 rounded-sm transition-all duration-300" style={{ height: `${hPct}%` }} />;
          })}
        </div>
        <div className="flex flex-col gap-2">
          <div className="flex justify-between items-center">
            <span className="text-white/50 text-xs font-bold ">Sync Correction</span>
            <span className="text-white font-bold text-sm tabular-nums">{audio.manualLatency > 0 ? "+" : ""}{Math.round(audio.manualLatency * 1000)}ms</span>
          </div>
          <input type="range" min={-0.5} max={0.5} step={0.01} value={audio.manualLatency}
            aria-label="Manual sync correction in seconds"
            onChange={e => audio.setManualLatency(Number(e.target.value))}
            className="w-full h-2 rounded-full appearance-none outline-none bg-white/20 cursor-pointer pointer-events-auto"
            style={{ background: `linear-gradient(to right, ${accent} 0 ${((audio.manualLatency + 0.5) / 1) * 100}%, rgba(255,255,255,0.2) ${((audio.manualLatency + 0.5) / 1) * 100}% 100%)` }} />
          <div className="flex items-center justify-between mt-1">
            <p className="text-[10px] text-white/40">Reported: {Math.round(audio.outputLatency * 1000)}ms.</p>
            <button type="button" onClick={() => audio.setManualLatency(0)} className="px-2 py-1 rounded bg-white/10 hover:bg-white/20 text-[10px] font-bold text-white transition-colors pointer-events-auto">Auto Sync</button>
          </div>
        </div>
      </div>
    </div>
  );
};

// ─────────────────────────────────────────────────────────
// InviteTab
// ─────────────────────────────────────────────────────────

const InviteTab = ({ onBack, roomId, onStateChange }: { onBack: () => void; roomId: string; onStateChange?: (query: string, resultsCount: number, loading: boolean) => void }) => {
  const [query, setQuery] = useState("");
  const [results, setResults] = useState<any[]>([]);
  const [loading, setLoading] = useState(false);
  const [inviting, setInviting] = useState<string | null>(null);

  useEffect(() => {
    onStateChange?.(query, results.length, loading);
  }, [query, results.length, loading, onStateChange]);

  useEffect(() => {
    if (!query.trim()) {
      setResults([]);
      return;
    }
    const timer = setTimeout(() => {
      setLoading(true);
      usersApi.search(query).then(res => {
        setResults(res.users || []);
        setLoading(false);
      }).catch(() => setLoading(false));
    }, 400);
    return () => clearTimeout(timer);
  }, [query]);

  const handleInvite = async (user?: any, rawEmail?: string) => {
    const id = user?.id || rawEmail;
    setInviting(id);
    try {
      await roomsApi.invite(roomId, user?.id, rawEmail);
      // Clear the query to indicate success and stay on the tab
      setQuery("");
    } catch (err) {
      console.error(err);
    } finally {
      setInviting(null);
    }
  };

  return (
    <div className="flex flex-col h-auto text-white pt-3 pb-3 px-5">
      <div className="flex items-center gap-2 mb-3 shrink-0">
        <button type="button" aria-label="Back to player" onClick={e => { e.stopPropagation(); onBack(); }} className="p-1.5 hover:bg-white/10 rounded-full transition-colors -ml-1 pointer-events-auto">
          <ChevronLeft className="w-4 h-4 text-white/70" />
        </button>
        <span className="text-xs font-bold text-white/60">Invite Friends</span>
      </div>
      <div className="flex flex-col">
        <div className="relative mb-3 shrink-0">
          <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-3.5 h-3.5 text-white/40" />
          <input
            name="syncbeats-island-search-input"
            type="search"
            inputMode="search"
            value={query}
            onChange={e => setQuery(e.target.value)}
            onKeyDown={e => {
              if (e.key === "Enter") {
                e.preventDefault();
                if (query.includes("@")) {
                  handleInvite(undefined, query);
                }
              }
            }}
            placeholder="Search name or email..."
            autoComplete="off"
            autoCorrect="off"
            autoCapitalize="none"
            spellCheck="false"
            data-1p-ignore="true"
            data-lpignore="true"
            data-form-type="other"
            aria-autocomplete="none"
            className="w-full bg-white/5 border border-white/10 rounded-full py-1.5 pl-9 pr-4 text-xs text-white placeholder-white/40 focus:outline-none focus:border-white/30"
          />
        </div>
        <div className="max-h-65 overflow-y-auto custom-scrollbar flex flex-col gap-2 pointer-events-auto">
          {loading ? (
            <div className="flex justify-center py-3"><Loader2 className="w-4 h-4 animate-spin text-white/40" /></div>
          ) : results.length > 0 ? (
            results.map((u: any) => (
              <div key={u.id} className="flex items-center justify-between p-2.5 bg-white/5 rounded-xl border border-white/5">
                <div className="flex flex-col min-w-0">
                  <span className="font-bold text-xs truncate">{u.name}</span>
                  <span className="text-[11px] text-white/40 truncate">{u.email}</span>
                </div>
                <button
                  onClick={() => handleInvite(u)}
                  disabled={inviting === u.id}
                  className="px-3.5 py-1 bg-white/10 hover:bg-white/20 rounded-full text-xs font-bold transition-colors disabled:opacity-50"
                >
                  {inviting === u.id ? <Loader2 className="w-3 h-3 animate-spin" /> : "Invite"}
                </button>
              </div>
            ))
          ) : query.includes("@") ? (
            <div className="flex items-center justify-between p-2.5 bg-white/5 rounded-xl border border-white/5">
              <div className="flex flex-col min-w-0">
                <span className="text-[10px] text-white/40 mb-0.5">Invite via email</span>
                <span className="font-bold text-xs truncate">{query}</span>
              </div>
              <button
                onClick={() => handleInvite(undefined, query)}
                disabled={inviting === query}
                className="px-3.5 py-1 bg-white/10 hover:bg-white/20 rounded-full text-xs font-bold transition-colors disabled:opacity-50 flex items-center gap-1"
              >
                {inviting === query ? <Loader2 className="w-3 h-3 animate-spin" /> : <><Send className="w-3 h-3"/> Send</>}
              </button>
            </div>
          ) : query.length > 0 ? (
            <div className="text-center text-white/40 text-xs py-2">No users found. Type a full email to invite via email.</div>
          ) : (
            <div className="text-center text-white/40 text-xs py-2">Search for friends to invite</div>
          )}
        </div>
      </div>
    </div>
  );
};

// ─────────────────────────────────────────────────────────
// RequestsTab
// ─────────────────────────────────────────────────────────

const RequestsTab = ({ requests, onApprove, onDeny, onBack }: {
  requests: JoinRequest[];
  onApprove: (id: string, name: string) => void;
  onDeny: (id: string) => void;
  onBack: () => void;
}) => (
  <div className="flex flex-col h-auto text-white pt-2 pb-4">
    <div className="flex items-center justify-between px-6 mb-4">
      <button type="button" aria-label="Close join requests" onClick={e => { e.stopPropagation(); onBack(); }} className="p-2 hover:bg-white/10 rounded-full transition-colors -ml-2 pointer-events-auto">
        <ChevronLeft className="w-5 h-5 text-white/50" />
      </button>
      <span className="text-sm font-bold text-white/50">Join Requests ({requests.length})</span>
      <div className="w-9" />
    </div>
    <div className="max-h-[320px] min-h-0 overflow-y-auto px-6 custom-scrollbar flex flex-col gap-2 pointer-events-auto" data-lenis-prevent="true">
      {requests.length === 0 ? (
        <div className="text-center text-white/40 text-xs mt-10">No pending requests</div>
      ) : requests.map(req => (
        <div key={req.socketId} className="flex items-center justify-between p-3 rounded-2xl bg-white/5 border border-white/10">
          <span className="font-semibold text-sm truncate pr-2">{req.displayName}</span>
          <div className="flex items-center gap-2 shrink-0">
            <button onClick={e => { e.stopPropagation(); onDeny(req.socketId); }} className="px-3 py-1.5 rounded-full bg-bad-500/20 text-bad-400 text-xs font-bold hover:bg-bad-500/30 transition-colors">Deny</button>
            <button onClick={e => { e.stopPropagation(); onApprove(req.socketId, req.displayName); }} className="px-3 py-1.5 rounded-full bg-ok-500 text-white text-xs font-bold hover:bg-ok-600 transition-colors">Approve</button>
          </div>
        </div>
      ))}
    </div>
  </div>
);

// ─────────────────────────────────────────────────────────
// Room Pill — the minimal 44px "pill" state
// ─────────────────────────────────────────────────────────

const RoomPill = ({
  effectivePlaying, trackUrl, isSyncing, loadingAudio, hasTrack, seekIndicator, volIndicator, onTogglePlayback, showAlbumArt = true
}: {
  effectivePlaying: boolean;
  trackTitle: string;
  trackUrl: string | null;
  isRoom: boolean;
  isSyncing: boolean;
  loadingAudio: boolean;
  hasTrack: boolean;
  seekIndicator: { amount: number; text: string } | null;
  volIndicator: { amount: number; text: string } | null;
  onTogglePlayback: () => void;
  showAlbumArt?: boolean;
}) => {
  const thumbUrl = getTrackThumbnail(trackUrl, 'mq');

  if (isSyncing && !loadingAudio) {
    // While buffering just show a subtle spinner — pill is in transit to extended anyway
    return (
      <div className="absolute inset-0 flex items-center justify-center gap-2">
        <Loader2 className="w-3.5 h-3.5 text-white/50 animate-spin" />
      </div>
    );
  }

  if (!hasTrack && !loadingAudio) {
    return (
      <div className="absolute inset-0 flex items-center justify-center gap-2 px-3 group">
        <Search className="w-3.5 h-3.5 text-white/50 group-hover:text-white transition-colors" />
        <span className="text-[11px] font-bold text-white/50 group-hover:text-white transition-colors">Search</span>
      </div>
    );
  }

  return (
    <div className="absolute inset-0 flex items-center px-2.5 gap-2.5">
      {/* Tiny thumbnail or disc */}
      <div className="w-7 h-7 rounded-[9px] shrink-0 overflow-hidden flex items-center justify-center bg-white/10">
        {showAlbumArt && thumbUrl
          ? <IslandArtwork key={thumbUrl} src={thumbUrl} />
          : <Disc className={`w-4 h-4 text-white/60 ${effectivePlaying ? "animate-[spin_4s_linear_infinite]" : ""}`} />}
      </div>
      {/* Dynamic Right Side: Seek | Vol | EQ | Play */}
      <div
        className="flex items-center gap-1 flex-1 justify-center cursor-pointer hover:opacity-80 transition-opacity pointer-events-auto"
        onClick={(e) => { e.stopPropagation(); onTogglePlayback(); }}
        onPointerDown={(e) => e.stopPropagation()}
        role="button"
        aria-busy={loadingAudio} aria-label={loadingAudio ? "Loading audio" : effectivePlaying ? "Pause" : "Play"}
      >
        {loadingAudio ? <Loader2 aria-hidden="true" className="w-4 h-4 text-white motion-safe:animate-spin" /> : volIndicator ? (
          <>
            {volIndicator.amount > 0 ? <Volume2 className="w-3.5 h-3.5 text-white" /> : <VolumeX className="w-3.5 h-3.5 text-white" />}
            <span className="text-[10px] font-black text-white tabular-nums">{volIndicator.text}</span>
          </>
        ) : seekIndicator ? (
          <>
            {seekIndicator.amount > 0 ? <FastForward className="w-3.5 h-3.5 text-white" /> : <Rewind className="w-3.5 h-3.5 text-white" />}
            <span className="text-[10px] font-black text-white tabular-nums">{seekIndicator.text}</span>
          </>
        ) : effectivePlaying ? (
          <AudioBars isPlaying={effectivePlaying} isSmall isVisible />
        ) : (
          <Play className="w-4 h-4 text-white/80 fill-white/80" />
        )}
      </div>
    </div>
  );
};

// ─────────────────────────────────────────────────────────
// RadialNavigatorPillContent — Temporary gesture overlay inside Dynamic Island
// ─────────────────────────────────────────────────────────

const RadialNavigatorPillContent = ({
  snappedItem,
}: {
  snappedItem: { id: string; label: string; sublabel: string; iconName: string } | null;
}) => {
  let IconComponent = Compass;
  if (snappedItem) {
    if (snappedItem.iconName === "Radio") IconComponent = Radio;
    else if (snappedItem.iconName === "Activity") IconComponent = Activity;
    else if (snappedItem.iconName === "Users") IconComponent = Users;
    else if (snappedItem.iconName === "LayoutGrid") IconComponent = LayoutGrid;
    else if (snappedItem.iconName === "MessageSquare") IconComponent = MessageSquare;
    else if (snappedItem.iconName === "UserPlus") IconComponent = UserPlus;
    else if (snappedItem.iconName === "LogOut") IconComponent = LogOut;
  }

  return (
    <div className="absolute inset-0 flex items-center justify-between px-3 gap-2.5 bg-black rounded-full select-none border-none">
      <div className="flex items-center gap-2.5 min-w-0 flex-1 px-1">
        <div className="w-7 h-7 rounded-full bg-white/10 flex items-center justify-center shrink-0">
          <IconComponent className={`w-4 h-4 text-white ${!snappedItem ? "animate-spin-slow" : ""}`} />
        </div>
        <div className="flex flex-col justify-center min-w-0">
          <span className="text-[11px] font-bold text-white truncate leading-tight">
            {snappedItem ? snappedItem.label : "Hold & Drag"}
          </span>
          <span className="text-[9px] font-semibold text-white/50 truncate leading-tight">
            {snappedItem ? "Release thumb to open" : "Move toward an icon to snap"}
          </span>
        </div>
      </div>
    </div>
  );
};

// ─────────────────────────────────────────────────────────
// Room Extended Pill — iOS live-activity style
// Left side: track + progress. Right side: sync bar
// ─────────────────────────────────────────────────────────

const RoomExtendedPill = ({
  effectivePlaying, trackTitle, trackUrl, activity, notice, loadingAudio,
  pendingRequestsCount, isHost, isPrivate, onRequestsClick, seekIndicator, volIndicator, onTogglePlayback,
  isStuck, onNextTrack, onRetry,
}: {
  effectivePlaying: boolean;
  loadingAudio: boolean;
  trackTitle: string;
  trackUrl: string | null;
  activity: IslandActivity | null;
  notice: IslandActivity | null;
  pendingRequestsCount: number;
  isHost: boolean;
  isPrivate: boolean;
  onRequestsClick: () => void;
  seekIndicator: { amount: number; text: string } | null;
  volIndicator: { amount: number; text: string } | null;
  onTogglePlayback: () => void;
  isStuck?: boolean;
  onNextTrack?: () => void;
  onRetry: () => void;
}) => {
  const audio = useAudio();
  const thumbUrl = getTrackThumbnail(trackUrl, 'mq');
  const title = trackTitle ? cleanTrackTitle(trackTitle) : 'SyncBeats';

  if (activity?.playback) {
    const failed = activity.status === 'failed';
    return (
      <div className="absolute inset-0 flex items-center gap-2 pl-3 pr-2" data-playback={activity.status}>
        <div className="relative grid size-9 shrink-0 place-items-center overflow-hidden rounded-xl bg-white/10">
          {thumbUrl ? <IslandArtwork key={thumbUrl} src={thumbUrl} /> : <Disc className="size-5 text-white/65" />}
        </div>
        <div className="min-w-0 flex-1">
          <div className="truncate text-[13px] font-semibold leading-5 tracking-tight text-white">{title}</div>
          <div role="status" className={cn("flex items-center gap-1.5 text-[11px] leading-4", failed ? "text-amber-200" : "text-white/70")}>
            {!failed && <Loader2 aria-hidden className="size-3 shrink-0 motion-safe:animate-spin" />}
            <span className="truncate">{activity.label}</span>
          </div>
        </div>
        {failed && (
          <button type="button" onPointerDown={e => e.stopPropagation()} onClick={e => { e.stopPropagation(); onRetry(); }}
            disabled={audio.retryIn > 0} aria-label={audio.retryIn ? `Retry in ${audio.retryIn} seconds` : "Retry"}
            className="grid h-11 min-w-11 shrink-0 place-items-center rounded-full text-xs font-semibold text-white focus-visible:outline-white">
            <span className="flex items-center gap-1 rounded-full bg-white/15 px-3 py-2 tabular-nums">
              {audio.retryIn ? <><RotateCw aria-hidden className="size-3" />{audio.retryIn}s</> : 'Retry'}
            </span>
          </button>
        )}
        <button type="button" aria-label="Skip track" onPointerDown={e => e.stopPropagation()}
          onClick={e => { e.stopPropagation(); onNextTrack?.(); }}
          className="grid size-11 shrink-0 place-items-center rounded-full bg-white/10 text-white hover:bg-white/20 focus-visible:outline-white">
          <SkipForward aria-hidden className="size-4 fill-current" />
        </button>
      </div>
    );
  }

  const isSyncing = activity?.status === 'active';

  return (
    <>
      <div className="absolute inset-0 flex items-stretch px-3 gap-2.5">
      {/* LEFT half: track info + playback progress */}
      <div className="flex items-center gap-2.5 flex-1 min-w-0 py-2">
        {/* Thumbnail */}
        <div className="w-7 h-7 rounded-[9px] shrink-0 overflow-hidden bg-white/10 flex items-center justify-center">
          {thumbUrl
            ? <IslandArtwork key={thumbUrl} src={thumbUrl} />
            : isSyncing
            ? <Loader2 className={`w-4 h-4 text-white/50 animate-spin`} />
            : <Disc className={`w-3.5 h-3.5 text-white/60 ${effectivePlaying ? "animate-[spin_4s_linear_infinite]" : ""}`} />}
        </div>

        {/* Title + progress line */}
        <div className="flex flex-col justify-center flex-1 min-w-0 pr-0.5">
          <div className="text-white text-[11px] font-semibold truncate leading-tight">
            {title ? title.split(/\s+/).slice(0, 5).join(" ") : (isSyncing ? "Syncing..." : "No track")}
          </div>
          {isSyncing && activity ? (
            <div className="mt-1.5 w-full">
              <SyncProgressBar
                activity={activity}
                isStuck={isStuck}
                onSkip={onNextTrack}
              />
            </div>
          ) : notice ? (
            <span className="mt-1 truncate text-[10px] text-white/70" role="status">{notice.label}</span>
          ) : (
            <CompactProgressBar isPlaying={effectivePlaying} isVisible />
          )}
        </div>

        {/* Dynamic Right Side: Seek | EQ | Pause */}
        <button
          type="button"
          className="flex items-center justify-center gap-1 shrink-0 min-w-11 min-h-11 rounded-full cursor-pointer hover:opacity-80 transition-opacity pointer-events-auto focus-visible:outline-2 focus-visible:outline-white"
          onClick={(e) => { e.stopPropagation(); onTogglePlayback(); }}
          onPointerDown={(e) => e.stopPropagation()}
          aria-busy={loadingAudio} aria-label={loadingAudio ? "Loading audio" : effectivePlaying ? "Pause" : "Play"}
        >
          {loadingAudio ? <Loader2 aria-hidden="true" className="w-4 h-4 text-white motion-safe:animate-spin" /> : volIndicator ? (
            <div className="flex items-center gap-1 text-white bg-white/10 px-2 py-0.5 rounded-full">
              {volIndicator.amount > 0 ? <Volume2 className="w-3.5 h-3.5" /> : <VolumeX className="w-3.5 h-3.5" />}
              <span className="text-[10px] font-black">{volIndicator.text}</span>
            </div>
          ) : seekIndicator ? (
            <div className="flex items-center gap-1 text-white bg-white/10 px-2 py-0.5 rounded-full">
              {seekIndicator.amount > 0 ? <FastForward className="w-3.5 h-3.5" /> : <Rewind className="w-3.5 h-3.5" />}
              <span className="text-[10px] font-black">{seekIndicator.text}</span>
            </div>
          ) : effectivePlaying ? (
            <AudioBars isPlaying={effectivePlaying} isSmall isVisible />
          ) : (
            <Play className="w-4 h-4 text-white/80 fill-white/80 shrink-0" />
          )}
        </button>
      </div>

      {/* RIGHT half: join requests (if any) */}
      {isHost && isPrivate && pendingRequestsCount > 0 && (
        <>
          {/* Divider */}
          <div className="w-px bg-white/10 self-stretch my-2.5 shrink-0" />
          <div className="flex items-center py-2 shrink-0">
            <button
              type="button"
              onPointerDown={e => e.stopPropagation()}
              onClick={e => { e.stopPropagation(); onRequestsClick(); }}
              aria-label={`${pendingRequestsCount} pending join requests`}
              className="flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-bad-500/20 text-bad-400 hover:bg-bad-500/30 transition-colors text-[10px] font-black pointer-events-auto whitespace-nowrap"
            >
              <Users className="w-3 h-3" />
              {pendingRequestsCount} pending
            </button>
          </div>
        </>
      )}
      </div>
    </>
  );
};

// ─────────────────────────────────────────────────────────
// DynamicIsland — main export
// ─────────────────────────────────────────────────────────

export function DynamicIsland() {
  const pathname = usePathname();
  const { user } = useAuth();
  const audio = useAudio();
  const upload = useUpload();
  const {
    isRoomPlaying, participants: roomParticipants, pendingPlay,
    incomingTrack, pendingRequests, hostId, joinStatus, isPrivate, deviceSyncProgress,
    play, pause, seek, nextTrack, prevTrack, prefetch,
  } = useSyncInfo();
  const isRoom = Boolean(pathname && pathname.includes("/room/"));
  const roomId = isRoom && pathname ? (pathname.split("/room/")[1]?.split("/")[0] ?? "") : "";
  const { layoutWidth: windowWidth, bounds: viewportBounds } = useIslandViewport();
  const isMobile = windowWidth > 0 && windowWidth < 768;
  const isHost = hostId === user?.id;
  const hasTrack = audio.hasTrack;
  const lookup = !hasTrack && incomingTrack?.roomId === roomId && incomingTrack.id.startsWith('resolve:') ? incomingTrack : null;
  const loadingAudio = audio.isBuffering || lookup?.status === 'active';
  const playbackError = audio.error || (lookup?.status === 'failed' ? 'No playable version found' : null);
  const playbackTitle = lookup?.title || audio.trackTitle;
  const effectivePlaying = isRoom ? isRoomPlaying : audio.isPlaying;
  const activeSocketIds = useMemo(
    () => new Set(roomParticipants.filter(p => !p.isReady && !p.isBlocked).map(p => p.socketId)),
    [roomParticipants]
  );
  const isAnyOtherDeviceBuffering = useMemo(() => {
    return Object.entries(deviceSyncProgress).some(
      ([sid, p]) => activeSocketIds.has(sid) && p < 100
    );
  }, [deviceSyncProgress, activeSocketIds]);
  const reduceMotion = useReducedMotion();
  const { settings } = useSettings();
  const islandCustomizer = settings.islandCustomizer || { glowColor: "none", autoShrinkDelaySec: 6, showAlbumArt: true };


  const activeGlowColorHex = useIslandAccent();


  // ── Island state machine
  // In room: pill / extended / expanded
  const [island, dispatchIsland] = useReducer(islandReducer, INITIAL_ISLAND);
  const islandState = islandView(island);
  const setIslandState = useCallback((view: IslandState) => {
    dispatchIsland({ type: view === 'expanded' ? 'open' : view === 'extended' ? 'preview' : 'close' });
  }, []);
  const [isExpanded, setIsExpanded] = useState(false); // non-room
  const islandRef = useRef<HTMLDivElement>(null);
  const [wiggle, setWiggle] = useState(false);
  const [isSwallowing, setIsSwallowing] = useState(false);
  const previewTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const submissionRef = useRef(0);
  const restoreTriggerFocus = useCallback(() => {
    const focused = document.activeElement;
    if (focused instanceof HTMLElement && islandRef.current?.contains(focused)) focused.blur();
    requestAnimationFrame(() => islandRef.current?.focus({ preventScroll: true }));
  }, []);
  const closeIsland = useCallback(() => {
    dispatchIsland({ type: 'close' });
    restoreTriggerFocus();
  }, [restoreTriggerFocus]);

  const uploadRef = useRef(upload);
  useEffect(() => {
    uploadRef.current = upload;
  }, [upload]);

  useEffect(() => {
    let dragCounter = 0;
    let cancelled = false;
    let dropTimer: ReturnType<typeof setTimeout> | undefined;

    const handleDragEnter = (e: DragEvent) => {
      e.preventDefault();
      dragCounter++;

      const types = e.dataTransfer?.types;
      let hasFiles = true; // Default to true to be safe
      if (types) {
        hasFiles = Array.from(types).some(t => 
          t.toLowerCase() === "files" || 
          t.toLowerCase().includes("file")
        );
      }
      if (hasFiles) {
        setWiggle(true);
      }
    };

    const handleDragLeave = (e: DragEvent) => {
      e.preventDefault();
      dragCounter--;
      if (dragCounter <= 0) {
        dragCounter = 0;
        setWiggle(false);
      }
    };

    const handleDragOver = (e: DragEvent) => {
      e.preventDefault();
      if (e.dataTransfer) {
        e.dataTransfer.dropEffect = 'copy';
      }
    };

    const handleDrop = async (e: DragEvent) => {
      e.preventDefault();
      dragCounter = 0;
      setWiggle(false);

      const files = Array.from(e.dataTransfer?.files || []);
      const audioFiles = files.filter(f => f.type.startsWith('audio/') || f.name.toLowerCase().endsWith('.mp3'));

      if (audioFiles.length > 0) {
        setIsSwallowing(true);
        const currentRoomId = roomId;
        if (dropTimer) clearTimeout(dropTimer);
        dropTimer = setTimeout(async () => {
          if (cancelled) return;
          setIsSwallowing(false);
          if (currentRoomId) {
            setIslandState("pill");
            setActiveTab("player");
            for (const file of audioFiles) {
              if (cancelled) break;
              try {
                await uploadRef.current.uploadFile(file, currentRoomId);
              } catch (err) {
                console.error("Failed to upload file", err);
              }
            }
          }
        }, 300);
      }
    };

    window.addEventListener("dragenter", handleDragEnter);
    window.addEventListener("dragleave", handleDragLeave);
    window.addEventListener("dragover", handleDragOver);
    window.addEventListener("drop", handleDrop);

    return () => {
      cancelled = true;
      if (dropTimer) clearTimeout(dropTimer);
      window.removeEventListener("dragenter", handleDragEnter);
      window.removeEventListener("dragleave", handleDragLeave);
      window.removeEventListener("dragover", handleDragOver);
      window.removeEventListener("drop", handleDrop);
    };
  }, [roomId, setIslandState]);

  const [activeTab, setActiveTab] = useState<IslandTab>("player");

  const [initialSearchMode, setInitialSearchMode] = useState<"youtube" | "spotify" | null>(null);

  const [slideDir, setSlideDir] = useState(1);

  const [seekIndicator, setSeekIndicator] = useState<{ amount: number; text: string } | null>(null);
  const seekTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [volIndicator, setVolIndicator] = useState<{ amount: number; text: string } | null>(null);
  const volTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  // ── Auto-sizing: measures actual rendered content height ──────────────────
  const [contentMeasureElement, setContentMeasureElement] = useState<HTMLDivElement | null>(null);
  const [measuredContentHeight, setMeasuredContentHeight] = useState(300);

  const [radialSnapInfo, setRadialSnapInfo] = useState<{
    isOpen: boolean;
    snappedItem: { id: string; label: string; sublabel: string; iconName: string } | null;
  } | null>(null);

  useEffect(() => {
    const handleRadialSnap = (e: any) => {
      if (e.detail?.isOpen) {
        setRadialSnapInfo(e.detail);
      } else {
        setRadialSnapInfo(null);
      }
    };
    window.addEventListener("radial-navigator:snap", handleRadialSnap as EventListener);
    return () => window.removeEventListener("radial-navigator:snap", handleRadialSnap as EventListener);
  }, []);

  const [isModalOpen, setIsModalOpen] = useState(false);

  useEffect(() => {
    const handleModalToggle = (e: any) => {
      setIsModalOpen(!!e.detail?.isOpen);
    };
    window.addEventListener("modal:toggle", handleModalToggle as EventListener);
    return () => window.removeEventListener("modal:toggle", handleModalToggle as EventListener);
  }, []);

  // ── ResizeObserver: auto-size island to content ──────────────────────────
  useLayoutEffect(() => {
    const el = contentMeasureElement;
    if (!el) return;
    // Set the opening target before paint; later observer updates track content
    // changes rather than adding a second resize after the entrance animation.
    if (el.scrollHeight > 0) setMeasuredContentHeight(el.scrollHeight);
    const ro = new ResizeObserver((entries) => {
      for (const entry of entries) {
        // Use borderBoxSize if available for accuracy, fallback to scrollHeight
        const h = entry.borderBoxSize?.[0]?.blockSize ?? (entry.target as HTMLElement).scrollHeight;
        if (h > 0) setMeasuredContentHeight(Math.ceil(h));
      }
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, [contentMeasureElement]);

  const netStats = useNetworkStats(isRoom, activeTab === "deviceInfo");


  const [isBufferingStuck, setIsBufferingStuck] = useState(false);

  useEffect(() => {
    setIsBufferingStuck(false);
    if (hasTrack && !audio.isReady && audio.downloadProgress === 0 && !audio.error) {
      const timer = setTimeout(() => {
        setIsBufferingStuck(true);
      }, 5000);
      return () => clearTimeout(timer);
    }
  }, [hasTrack, audio.trackUrl, audio.isReady, audio.downloadProgress, audio.error]);

  const activity = useMemo<IslandActivity | null>(() => {
    if (!isRoom) return null;
    const fromTransfer = (transfer: TrackActivity, prefix: string): IslandActivity => ({
      id: transfer.roomId + ':' + transfer.id,
      status: transfer.status,
      progress: transfer.indeterminate ? null : transfer.progress,
      label: transfer.status === 'failed' ? transfer.error || 'Could not prepare this track'
        : transfer.status === 'cancelled' ? 'Transfer cancelled'
        : transfer.status === 'complete' ? 'Added to queue' : prefix + transfer.title,
    });
    const playback = playbackActivity({
      id: lookup?.id || 'audio:' + trackCacheKey(audio.trackUrl || ''),
      error: playbackError, finding: lookup?.status === 'active',
      streaming: hasTrack && !!ytId(audio.trackUrl),
      phase: isStreamTrack(audio.trackUrl) ? audio.streamPhase : 'buffering',
      slow: isBufferingStuck,
      ready: audio.isReady, buffering: loadingAudio, waitingForPeers: pendingPlay && activeSocketIds.size > 0,
    });
    if (playback) return playback;
    if (hasTrack && !audio.isReady) return {
      id: 'audio:' + trackCacheKey(audio.trackUrl || ''), status: 'active',
      label: audio.downloadProgress >= 100 ? 'Preparing audio' : 'Loading audio',
      progress: audio.downloadIndeterminate || audio.downloadProgress >= 100 ? null : audio.downloadProgress,
    };
    if (upload.activity?.roomId === roomId && upload.activity.status === 'active') return fromTransfer(upload.activity, 'Adding: ');
    if (incomingTrack?.roomId === roomId && incomingTrack.status === 'active') return fromTransfer(incomingTrack, 'Preparing: ');
    if (incomingTrack?.roomId === roomId && incomingTrack.status === 'failed') return fromTransfer(incomingTrack, '');
    if (pendingPlay && (isAnyOtherDeviceBuffering || activeSocketIds.size > 0)) {
      const progresses = [...activeSocketIds].map(id => deviceSyncProgress[id]).filter(Number.isFinite);
      return { id: 'peers:' + trackCacheKey(audio.trackUrl || ''), status: 'active', label: 'Waiting for devices',
        progress: progresses.length ? Math.round(progresses.reduce((a, b) => a + b, 0) / progresses.length) : null };
    }
    if (upload.activity?.roomId === roomId) return fromTransfer(upload.activity, '');
    if (incomingTrack?.roomId === roomId) return fromTransfer(incomingTrack, '');
    return null;
  }, [isRoom, roomId, hasTrack, loadingAudio, lookup, playbackError, isBufferingStuck, audio.streamPhase, audio.trackUrl, audio.isReady, audio.downloadProgress, audio.downloadIndeterminate,
      upload.activity, incomingTrack, pendingPlay, isAnyOtherDeviceBuffering, activeSocketIds, deviceSyncProgress]);

  useEffect(() => { dispatchIsland({ type: 'reset' }); }, [pathname]);
  useEffect(() => {
    dispatchIsland({ type: 'context', playing: effectivePlaying && hasTrack,
      requests: isHost && isPrivate && pendingRequests.length > 0, activity });
  }, [effectivePlaying, hasTrack, isHost, isPrivate, pendingRequests.length, activity, pathname]);

  // A single completion timer owns dismissal. Progress updates do not restart it.
  const noticeId = island.notice?.id;
  const activityIsActive = island.activity?.status === 'active';
  useEffect(() => {
    if (!noticeId || island.expanded || activityIsActive) return;
    const timer = setTimeout(() => dispatchIsland({ type: 'dismiss', id: noticeId }), 1200);
    return () => clearTimeout(timer);
  }, [noticeId, island.expanded, activityIsActive, pathname]);

  useEffect(() => () => {
    for (const ref of [previewTimerRef, seekTimeoutRef, volTimeoutRef]) {
      if (ref.current) clearTimeout(ref.current);
    }
  }, [pathname]);

  // ── Default to search tab if manually expanded with no track and player tab active
  useEffect(() => {
    if (isRoom && !hasTrack && !lookup && islandState === "expanded" && activeTab === "player") {
      setInitialSearchMode("youtube");
      setActiveTab("search");
    }
  }, [isRoom, hasTrack, lookup, islandState, activeTab]);

  const showVolIndicator = useCallback((deltaOrAbs: number, isAbsolute = false) => {
    setVolIndicator({ amount: deltaOrAbs, text: isAbsolute ? `${deltaOrAbs}%` : `${deltaOrAbs > 0 ? "+" : ""}${deltaOrAbs}%` });
    if (volTimeoutRef.current) clearTimeout(volTimeoutRef.current);
    volTimeoutRef.current = setTimeout(() => setVolIndicator(null), 800);
  }, []);

  useEffect(() => {
    const handleShowDeviceInfo = () => {
      setActiveTab("deviceInfo");
      if (isRoom) setIslandState("expanded");
      else setIsExpanded(true);
    };
    window.addEventListener("showDeviceInfo", handleShowDeviceInfo);
    return () => window.removeEventListener("showDeviceInfo", handleShowDeviceInfo);
  }, [isRoom]);

  useEffect(() => {
    const handleExpandAdd = () => {
      setInitialSearchMode("youtube");
      setSlideDir(0);
      setActiveTab("search");
      if (isRoom) setIslandState("expanded");
      else setIsExpanded(true);
    };
    const handleExpandSpotify = () => {
      setInitialSearchMode("spotify");
      setSlideDir(0);
      setActiveTab("search");
      if (isRoom) setIslandState("expanded");
      else setIsExpanded(true);
    };
    const handleExpandInvite = () => {
      setSlideDir(0);
      setActiveTab("invite");
      if (isRoom) setIslandState("expanded");
      else setIsExpanded(true);
    };
    const handleExpandSync = () => {
      setSlideDir(0);
      setActiveTab("network");
      if (isRoom) setIslandState("expanded");
      else setIsExpanded(true);
    };

    document.addEventListener("island:expand-add", handleExpandAdd);
    document.addEventListener("island:expand-spotify", handleExpandSpotify);
    document.addEventListener("island:expand-invite", handleExpandInvite);
    document.addEventListener("island:expand-sync", handleExpandSync);
    return () => {
      document.removeEventListener("island:expand-add", handleExpandAdd);
      document.removeEventListener("island:expand-spotify", handleExpandSpotify);
      document.removeEventListener("island:expand-invite", handleExpandInvite);
      document.removeEventListener("island:expand-sync", handleExpandSync);
    };
  }, [isRoom]);

  // ── Reset tab when closing
  useEffect(() => {
    if (isRoom) {
      if (islandState === "pill") {
        const t = setTimeout(() => { setActiveTab("player"); }, 500);
        return () => clearTimeout(t);
      }
    } else {
      if (!isExpanded) {
        const t = setTimeout(() => { setActiveTab("player"); }, 500);
        return () => clearTimeout(t);
      }
    }
  }, [islandState, isExpanded, isRoom]);

  // ── Click outside to close
  useEffect(() => {
    const expanded = isRoom ? islandState === "expanded" : isExpanded;
    if (!expanded) return;
    const handleClickOutside = (e: MouseEvent) => {
      if (!document.contains(e.target as Node)) return;
      if (islandRef.current && !islandRef.current.contains(e.target as Node)) {
        if (isRoom) closeIsland();
        else setIsExpanded(false);
      }
    };
    let active = true;
    const id = requestAnimationFrame(() => {
      if (active) document.addEventListener("mousedown", handleClickOutside);
    });
    return () => {
      active = false;
      cancelAnimationFrame(id);
      document.removeEventListener("mousedown", handleClickOutside);
    };
  }, [islandState, isExpanded, isRoom, closeIsland]);

  const showSeekIndicator = useCallback((amount: number) => {
    if (seekTimeoutRef.current) clearTimeout(seekTimeoutRef.current);
    setSeekIndicator({ amount, text: amount > 0 ? `+${amount}s` : `${Math.abs(amount)}s` });
    seekTimeoutRef.current = setTimeout(() => setSeekIndicator(null), 1500);
  }, []);

  const handleTabChange = useCallback((newTab: IslandTab) => {
    if (activeTab === newTab) return;
    const order: Record<IslandTab, number> = { network: -1, player: 0, search: 1, invite: 2, requests: 3, deviceInfo: 4 };
    setSlideDir(order[newTab] > order[activeTab] ? 1 : -1);
    setActiveTab(newTab);
  }, [activeTab]);

  // ── Dimensions
  const displayName = user?.name ?? "Guest";
  const initials = displayName.split(" ").map((n: string) => n[0]).join("").toUpperCase().slice(0, 2);
  const isProfile = pathname.includes("/profile");

  const displayTime = audio.currentTime || 0;
  const displayProgress = audio.duration > 0 ? Math.min(1, displayTime / audio.duration) : 0;

  const handleToggle = useCallback((e?: React.MouseEvent | KeyboardEvent) => {
    e?.stopPropagation();
    audio.unlockAudio();
    if (isRoom && roomId) {
      if (!playbackError && (effectivePlaying || pendingPlay)) pause();
      else play();
    } else {
      audio.toggle();
    }
  }, [audio, isRoom, roomId, playbackError, effectivePlaying, pendingPlay, play, pause]);

  const handleNext = useCallback((e?: React.MouseEvent) => {
    e?.stopPropagation();
    audio.unlockAudio();
    if (isRoom && roomId) nextTrack();
  }, [audio, isRoom, roomId, nextTrack]);

  const handlePrev = useCallback((e?: React.MouseEvent) => {
    e?.stopPropagation();
    audio.unlockAudio();
    if (isRoom && roomId) prevTrack();
  }, [audio, isRoom, roomId, prevTrack]);

  const handleSeek = useCallback((posSecs: number) => {
    if (isRoom && roomId) seek(posSecs * 1000);
    else audio.seek(posSecs);
  }, [audio, isRoom, roomId, seek]);

  // ── Keyboard shortcuts
  const _keyboardStateRef = useRef({ isRoom, roomId, effectivePlaying, pendingPlay });
  useEffect(() => { _keyboardStateRef.current = { isRoom, roomId, effectivePlaying, pendingPlay }; }, [isRoom, roomId, effectivePlaying, pendingPlay]);

  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.defaultPrevented || (e.target instanceof Element && e.target.closest('input, textarea, select, button, [role="tab"], [role="button"]')) || (document.activeElement as HTMLElement)?.isContentEditable) return;
      const state = _keyboardStateRef.current;
      if (e.code === "Space") {
        e.preventDefault();
        audio.unlockAudio();
        if (state.isRoom && state.roomId) {
          if (!playbackError && (state.effectivePlaying || state.pendingPlay)) pause();
          else play();
        } else audio.toggle();
      } else if (e.code === "ArrowLeft") {
        e.preventDefault();
        const newTime = Math.max(0, audio.getTruePosition() - 5);
        showSeekIndicator(-5);
        if (state.isRoom && state.roomId) seek(newTime * 1000);
        else audio.seek(newTime);
      } else if (e.code === "ArrowRight") {
        e.preventDefault();
        const newTime = Math.min(audio.duration || 0, audio.getTruePosition() + 5);
        showSeekIndicator(5);
        if (state.isRoom && state.roomId) seek(newTime * 1000);
        else audio.seek(newTime);
      } else if (e.code === "ArrowUp") {
        e.preventDefault();
        const cur = audio.getVolume ? audio.getVolume() : audio.volume;
        const newVol = Math.min(100, cur + 10);
        if (newVol !== cur) {
          audio.setVolume(newVol);
          showVolIndicator(newVol - cur);
          if (state.isRoom && state.roomId && getSocket().connected) {
            getSocket().emit("room:setParticipantVolume", { roomId: state.roomId, targetSocketId: getSocket().id, volume: newVol });
          }
        }
      } else if (e.code === "ArrowDown") {
        e.preventDefault();
        const cur = audio.getVolume ? audio.getVolume() : audio.volume;
        const newVol = Math.max(0, cur - 10);
        if (newVol !== cur) {
          audio.setVolume(newVol);
          showVolIndicator(newVol - cur);
          if (state.isRoom && state.roomId && getSocket().connected) {
            getSocket().emit("room:setParticipantVolume", { roomId: state.roomId, targetSocketId: getSocket().id, volume: newVol });
          }
        }
      } else if (e.code === "KeyM") {
        e.preventDefault();
        if (audio.toggleMute) {
          const newVol = audio.toggleMute();
          showVolIndicator(newVol, true);
          if (state.isRoom && state.roomId && getSocket().connected) {
            getSocket().emit("room:setParticipantVolume", { roomId: state.roomId, targetSocketId: getSocket().id, volume: newVol });
          }
        }
      }
    };

    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [audio, playbackError, play, pause, seek]);

  const isSyncingNow = isRoom && activity?.status === 'active';

  const isExpanded_room = islandState === 'expanded';
  const isExtended_room = islandState === 'extended';
  const showSecondary = isRoom && showBackgroundProgress({
    prefetching: prefetch.isPrefetching,
    expanded: isExpanded_room,
    foregroundBusy: activity?.status === 'active',
    searchBusy: !!upload.activeImport?.isImporting,
    gestureActive: !!(wiggle || isSwallowing || radialSnapInfo?.isOpen),
  });
  const [secondaryExiting, setSecondaryExiting] = useState(false);
  useEffect(() => { if (showSecondary) setSecondaryExiting(true); }, [showSecondary]);
  useEffect(() => { if (isModalOpen || !isRoom) setSecondaryExiting(false); }, [isModalOpen, isRoom]);
  const secondaryReserve = showSecondary || secondaryExiting ? SECONDARY_SIZE + SECONDARY_GAP : 0;
  const secondaryProgressLabel = prefetch.isIndeterminate ? 'preparing' : `${prefetch.nextTrackProgress}%`;
  const secondaryLabel = prefetch.nextTrackTitle
    ? `Next track: ${prefetch.nextTrackTitle} — ${secondaryProgressLabel}` : `Next track — ${secondaryProgressLabel}`;
  const availableWidth = Math.max(1, viewportBounds.width - secondaryReserve);
  const pillWidth = Math.min(hasTrack ? 120 : 86, availableWidth);
  const hasPending = isHost && isPrivate && pendingRequests.length > 0;
  const extendedWidth = Math.min(hasPending ? 460 : 360, availableWidth);
  const maxIslandHeight = Math.max(1, viewportBounds.height);
  const expandedSize = expandedPanelSize(viewportBounds, activeTab, measuredContentHeight);
  const expandedWidth = expandedSize.width;
  const expandedHeight = expandedSize.height;
  const extendedHeight = Math.min((!activity?.playback && (isSyncingNow || hasPending)) ? EXTENDED_ACTIVITY_HEIGHT : EXTENDED_PLAYER_HEIGHT, maxIslandHeight);
  const dropZoneSize = Math.min(240, availableWidth, maxIslandHeight);
  const currentWidth = wiggle || isSwallowing ? dropZoneSize
    : radialSnapInfo?.isOpen ? Math.min(265, availableWidth)
    : isExpanded_room ? expandedWidth : isExtended_room ? extendedWidth : pillWidth;
  const currentHeight = Math.min(maxIslandHeight, wiggle || isSwallowing ? dropZoneSize
    : isExpanded_room ? expandedHeight : isExtended_room ? extendedHeight : COMPACT_HEIGHT);
  const currentRadius = wiggle || isSwallowing ? 48 : isExpanded_room ? 32 : currentHeight / 2;
  const renderedSize = useIslandSize(islandRef, isRoom && !isModalOpen && joinStatus !== 'pending' && joinStatus !== 'denied');
  const docking = useIslandDock(false,
    isExpanded_room, {
      width: Math.min(renderedSize?.width ?? currentWidth, availableWidth) + secondaryReserve,
      height: Math.min(renderedSize?.height ?? currentHeight, maxIslandHeight),
    }, viewportBounds);

  useEffect(() => {
    if (!isExpanded_room || !isRoom) return;
    const frame = requestAnimationFrame(() => {
      if (!islandRef.current?.contains(document.activeElement)) islandRef.current?.focus({ preventScroll: true });
    });
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') { event.preventDefault(); closeIsland(); return; }
      if (event.key !== 'Tab') return;
      const focusable = Array.from(islandRef.current?.querySelectorAll<HTMLElement>(
        'button:not(:disabled), a[href], input:not(:disabled), select:not(:disabled), textarea:not(:disabled), [tabindex="0"]'
      ) || []).filter(element => element.getClientRects().length > 0);
      const first = focusable[0];
      const last = focusable.at(-1);
      if (!first || !last) { event.preventDefault(); return; }
      if (event.shiftKey && (document.activeElement === first || document.activeElement === islandRef.current)) {
        event.preventDefault(); last.focus();
      } else if (!event.shiftKey && (document.activeElement === last || document.activeElement === islandRef.current)) {
        event.preventDefault(); first.focus();
      }
    };
    document.addEventListener('keydown', onKey);
    return () => { cancelAnimationFrame(frame); document.removeEventListener('keydown', onKey); };
  }, [isExpanded_room, isRoom, closeIsland]);

  // ── Render guard
  if (isModalOpen) return null;
  if (isRoom && joinStatus === "denied") return null;

  // ── Non-room layout (nav bar)
  if (!isRoom) {
    // Legacy compact/expanded for non-room

    return (
      <div 
        className="fixed left-0 right-0 z-50 flex justify-center pointer-events-none"
        style={{
          top: "max(calc(1.5rem + 2px), calc(env(safe-area-inset-top, 0px) + 0.5rem + 2px))",
        }}
      >
        <div className="pointer-events-auto glass-panel w-[92%] max-w-5xl rounded-4xl px-4 sm:px-6 md:px-8 py-3.5 flex items-center justify-between shadow-2xl select-none">
          <Link href="/room/default" className="flex items-center gap-2 sm:gap-3 group">
            <SyncBeatsLogo markClassName="h-9 w-9 sm:h-10 sm:w-10 group-hover:scale-105 transition-transform" wordmarkClassName="text-base sm:text-lg" />
          </Link>
          <div className="flex items-center gap-3 sm:gap-5">
            <ThemeToggle />
            <div className="w-px h-6 bg-foreground/10 hidden sm:block" />
            {isProfile ? (
              <Link href="/room/default" className="h-9 px-5 flex items-center justify-center rounded-xl bg-foreground/10 text-foreground text-xs sm:text-sm font-bold hover:bg-foreground hover:text-background active:scale-95 transition-all">Done</Link>
            ) : (
              <div onClick={() => window.dispatchEvent(new CustomEvent("open-profile-modal"))} className="flex items-center gap-3 cursor-pointer group outline-none">
                <div className="text-right hidden sm:block">
                  <div className="text-sm font-bold text-foreground">{displayName}</div>
                  <div className="text-xs font-semibold text-foreground/40">{user?.email ?? ""}</div>
                </div>
                <div className="w-9 h-9 sm:w-10 sm:h-10 rounded-xl flex items-center justify-center border-2 border-transparent glass-panel group-active:scale-95 transition-all shadow-md">
                  <span className="text-xs sm:text-sm font-black text-foreground">{initials}</span>
                </div>
              </div>
            )}
          </div>
        </div>
      </div>
    );
  }

  const openIsland = () => {
    if (previewTimerRef.current) clearTimeout(previewTimerRef.current);
    previewTimerRef.current = null;
    setSlideDir(0);
    if (!hasTrack && !lookup) { setInitialSearchMode('youtube'); setActiveTab('search'); }
    else if (activity?.playback) setActiveTab('player');
    dispatchIsland({ type: 'open' });
  };

  return (
    <>
      {/* Backdrop */}
      <motion.div
        className="fixed inset-0 z-40 pointer-events-none"
        animate={{ opacity: isExpanded_room ? 1 : 0, backgroundColor: isExpanded_room ? "rgba(0,0,0,0.5)" : "rgba(0,0,0,0)" }}
        transition={{ duration: 0.35, ease: EASE_OUT }}
        style={{ pointerEvents: isExpanded_room ? "auto" : "none", backdropFilter: isExpanded_room ? "blur(3px)" : "blur(0px)", WebkitBackdropFilter: isExpanded_room ? "blur(3px)" : "blur(0px)" }}
        onClick={closeIsland}
      />

      <div 
        className="fixed z-[100] flex flex-col items-center pointer-events-none left-1/2 -translate-x-1/2"
        style={{
          top: "max(20px, calc(env(safe-area-inset-top, 0px) + 10px))",
        }}
      >
        {/* relative: anchors the secondary circle to the island's right edge.
            x slides the pair left by half the circle's footprint so the two
            stay centred as a group instead of the circle hanging off-screen. */}
        <motion.div
          className="relative flex items-center"
          animate={{ x: -secondaryReserve / 2 }}
          transition={reduceMotion ? { duration: 0.2, ease: "easeOut" } : SHAPE_SPRING}
        >
        <motion.div
          ref={islandRef}
          onContextMenu={e => e.preventDefault()}
          role={isExpanded_room ? 'dialog' : 'button'}
          aria-label={isExpanded_room ? 'Room controls' : 'Open music controls'}
          aria-expanded={isExpanded_room}
          aria-modal={isExpanded_room || undefined}
          tabIndex={isExpanded_room ? -1 : 0}
          onClickCapture={event => {
            if (docking.suppressClick()) { event.preventDefault(); event.stopPropagation(); }
          }}
          onMouseEnter={() => {
            if (!isMobile && hasTrack && !isExpanded_room) {
              if (previewTimerRef.current) clearTimeout(previewTimerRef.current);
              // Brief hover intent keeps an ordinary click from first widening
              // the pill; clicking cancels this preview and expands directly.
              previewTimerRef.current = setTimeout(() => dispatchIsland({ type: 'preview' }), 180);
            }
          }}
          onMouseLeave={() => {
            if (!isMobile) {
              if (previewTimerRef.current) clearTimeout(previewTimerRef.current);
              previewTimerRef.current = setTimeout(() => dispatchIsland({ type: 'end-preview' }), 1200);
            }
          }}
          onKeyDown={event => {
            if (event.target === event.currentTarget && !isExpanded_room && (event.key === 'Enter' || event.key === ' ')) {
              event.preventDefault(); event.stopPropagation(); openIsland();
            }
          }}
          onClick={event => {
            if (isExpanded_room || docking.suppressClick()) return;
            if ((event.target as Element).closest('button, a, input, select, textarea, [role="slider"]')) return;
            openIsland();
          }}
          initial={false}
          transition={{
            width: reduceMotion ? { duration: 0.2, ease: "easeOut" } : SHAPE_SPRING,
            height: reduceMotion ? { duration: 0.2, ease: "easeOut" } : SHAPE_SPRING,
            borderRadius: reduceMotion ? { duration: 0.2, ease: "easeOut" } : SHAPE_SPRING,
            scale: reduceMotion ? { duration: 0 } : isSwallowing ? { duration: 0.5, ease: "easeInOut" } : { type: "spring", stiffness: 400, damping: 30, mass: 0.6 },
            x: wiggle && !isSwallowing ? { duration: 1.5, repeat: Infinity, ease: "easeInOut" } : { type: "spring", stiffness: 400, damping: 30 }
          }}
          animate={{
            width: currentWidth,
            height: currentHeight,
            borderRadius: currentRadius,
            scale: reduceMotion ? 1 : isSwallowing ? [1, 1.08, 0.85] : 1,
            x: wiggle && !isSwallowing && !reduceMotion ? [0, -5, 5, -5, 5, -5, 5, 0] : 0
          }}
          style={{
            backgroundColor: "#000000",
            cursor: isExpanded_room ? "default" : "pointer",
            position: "relative",
            overflow: "hidden",
            display: "flex",
            flexDirection: "column",
            willChange: "width, height, border-radius",
            transform: "translateZ(0)",
            maxHeight: maxIslandHeight,
            maxWidth: viewportBounds.width - secondaryReserve,
            touchAction: isMobile && !isExpanded_room ? 'none' : 'auto',
            WebkitUserSelect: "none",
            WebkitTouchCallout: "none",
            userSelect: "none",
          }}
          className="pointer-events-auto select-none no-touch-select focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-white"
        >
          {/* Temporary Radial Navigator Gesture Overlay */}
          <AnimatePresence>
            {radialSnapInfo?.isOpen && (
              <motion.div
                key="radial-content"
                initial={{ opacity: 0, scale: 0.95 }}
                animate={{ opacity: 1, scale: 1 }}
                exit={{ opacity: 0, scale: 0.95 }}
                transition={{ duration: 0.15 }}
                className="absolute inset-0 z-30 bg-black rounded-full"
              >
                <RadialNavigatorPillContent snappedItem={radialSnapInfo.snappedItem} />
              </motion.div>
            )}
          </AnimatePresence>

          {/* Pill content */}
          <AnimatePresence initial={false}>
            {islandState === "pill" && !wiggle && (
              <motion.div
                key="pill-content"
                {...contentMorph(!!reduceMotion)}
                className="absolute left-0 top-0"
                style={{ width: pillWidth, height: Math.min(COMPACT_HEIGHT, maxIslandHeight) }}
              >
                <RoomPill
                  loadingAudio={loadingAudio}
                  effectivePlaying={effectivePlaying}
                  trackTitle={playbackTitle}
                  trackUrl={audio.trackUrl}
                  isRoom={isRoom}
                  isSyncing={isSyncingNow}
                  hasTrack={hasTrack}
                  seekIndicator={seekIndicator}
                  volIndicator={volIndicator}
                  onTogglePlayback={handleToggle}
                  showAlbumArt={islandCustomizer.showAlbumArt}
                />
              </motion.div>
            )}


          {/* Extended content */}
            {islandState === "extended" && (
              <motion.div
                key="extended-content"
                {...contentMorph(!!reduceMotion)}
                className="absolute left-0 top-0"
                style={{ width: extendedWidth, height: extendedHeight }}
              >
                <RoomExtendedPill
                  loadingAudio={loadingAudio}
                  effectivePlaying={effectivePlaying}
                  trackTitle={playbackTitle}
                  trackUrl={audio.trackUrl}
                  activity={activity}
                  notice={island.notice}
                  pendingRequestsCount={pendingRequests?.length || 0}
                  isHost={isHost}
                  isPrivate={isPrivate}
                  onRequestsClick={() => { setActiveTab("requests"); setIslandState("expanded"); }}
                  seekIndicator={seekIndicator}
                  volIndicator={volIndicator}
                  onTogglePlayback={handleToggle}
                  isStuck={isBufferingStuck}
                  onNextTrack={handleNext}
                  onRetry={handleToggle}
                />
              </motion.div>
            )}


          {/* Expanded content */}
            {isExpanded_room && !wiggle && (
              <motion.div
                key="expanded-tab-container"
                {...contentMorph(!!reduceMotion)}
                className="absolute left-0 top-0 flex flex-col pointer-events-auto overflow-hidden"
                // Keep the body at its destination size while the outer shell
                // reveals it, so controls don't reflow through pill widths.
                style={{ width: expandedWidth, height: expandedHeight }}
              >
                <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain" style={{ touchAction: 'pan-y' }}>
                <div ref={setContentMeasureElement}>
                <AnimatePresence custom={slideDir} initial={false} mode="wait">
                  {activeTab === "player" && (
                    <motion.div key="player" custom={slideDir} variants={tabVariants} initial="enter" animate="center" exit="exit" transition={SPRING} className="w-full relative">

                      <PlayerTab
                        loadingAudio={loadingAudio}
                        effectivePlaying={effectivePlaying}
                        trackTitle={playbackTitle}
                        trackUrl={audio.trackUrl}
                        isReady={audio.isReady}
                        error={playbackError}
                        retryIn={audio.retryIn}
                        playback={activity?.playback ? activity : null}
                        downloadProgress={audio.downloadProgress}
                        audio={audio}
                        deviceSyncProgress={deviceSyncProgress}
                        progress={displayProgress}
                        displayTime={displayTime}
                        duration={audio.duration}
                        hasTrack={hasTrack}
                        onToggle={handleToggle}
                        onNext={handleNext}
                        onPrev={handlePrev}
                        onSeek={handleSeek}
                        onTabChange={handleTabChange}
                        isRoom={isRoom}
                        roomParticipants={roomParticipants}
                        pendingRequestsCount={pendingRequests?.length || 0}
                        isHost={isHost}
                        isPrivate={isPrivate}
                        isVisible={isExpanded_room}
                      />
                    </motion.div>
                  )}
                  {activeTab === "network" && (
                    <motion.div key="network" custom={slideDir} variants={tabVariants} initial="enter" animate="center" exit="exit" transition={SPRING} className="w-full relative">
                      <NetworkTab onBack={() => handleTabChange("player")} netStats={netStats} audio={audio} />
                    </motion.div>
                  )}
                  {activeTab === "search" && (
                    <motion.div key="search" custom={slideDir} variants={tabVariants} initial="enter" animate="center" exit="exit" transition={SPRING} className="w-full relative">
                      <SearchTab 
                        key={user?.id ?? 'anonymous'}
                        roomId={roomId!} 
                        initialMode={initialSearchMode}
                        onBack={() => setActiveTab("player")} 
                        isSearchOnly={false} 
                        isPlaying={audio.isPlaying}
                        hasTrack={hasTrack}
                        onSuccess={(playNow) => {
                          setActiveTab('player');
                          if (playNow) dispatchIsland({ type: 'close' });
                          else dispatchIsland({ type: 'submitted', id: `enqueue:${roomId}:${++submissionRef.current}` });
                          restoreTriggerFocus();
                        }}
                      />
                    </motion.div>
                  )}
                  {(activeTab === "deviceInfo" || activeTab === "invite") && (
                    <motion.div key="invite-tab" custom={slideDir} variants={tabVariants} initial="enter" animate="center" exit="exit" transition={SPRING} className="w-full relative">
                      <InviteTab 
                        onBack={() => setActiveTab("player")} 
                        roomId={roomId || ''}
                      />
                    </motion.div>
                  )}
                  {activeTab === "requests" && (
                    <motion.div key="requests" custom={slideDir} variants={tabVariants} initial="enter" animate="center" exit="exit" transition={SPRING} className="w-full relative h-auto">
                      <RequestsTab
                        requests={pendingRequests || []}
                        onApprove={(id: any, name: any) => {
                          document.dispatchEvent(new CustomEvent("room:action-approve", { detail: { socketId: id, displayName: name } }));
                          if ((pendingRequests?.length || 0) <= 1) setIslandState("pill");
                        }}
                        onDeny={(id: any) => {
                          document.dispatchEvent(new CustomEvent("room:action-deny", { detail: { socketId: id } }));
                          if ((pendingRequests?.length || 0) <= 1) setIslandState("pill");
                        }}
                        onBack={() => setIslandState("pill")}
                      />
                    </motion.div>
                  )}
                </AnimatePresence>
                </div>{/* measured body */}
                </div>{/* scrolling body */}
              </motion.div>
            )}
          </AnimatePresence>

          {/* Drop Overlay */}
          <AnimatePresence>
            {(wiggle || isSwallowing) && (
              <motion.div
                key="drop-overlay"
                initial={{ opacity: 0, scale: 0.8 }}
                animate={{ opacity: 1, scale: isSwallowing ? 0.5 : 1 }}
                exit={{ opacity: 0, scale: 0.8 }}
                transition={{ duration: 0.3, ease: "easeInOut" }}
                className="absolute inset-0 z-50 flex flex-col items-center justify-center"
              >
                <motion.div 
                  animate={{ y: isSwallowing ? 20 : 0, scale: isSwallowing ? 0 : 1 }}
                  transition={{ duration: 0.3, ease: "backIn" }}
                  className="w-16 h-16 rounded-full bg-white/20 flex items-center justify-center mb-4 shadow-2xl"
                >
                  <Upload className="w-8 h-8 text-white" />
                </motion.div>
                <motion.span 
                  animate={{ opacity: isSwallowing ? 0 : 1 }}
                  transition={{ duration: 0.2 }}
                  className="text-lg font-bold text-white tracking-wide drop-shadow-md"
                >
                  Drop MP3
                </motion.span>
              </motion.div>
            )}
          </AnimatePresence>

        {/* Gloss overlay removed — the island stays flat black, no gradients. */}
        </motion.div>

        {/* ── Secondary island: detached circle for background tasks ──
            Absolutely placed off the island's right edge, so as the island
            animates between pill and extended the circle tracks its edge. */}
        <div
          className="absolute left-full top-0 h-full flex items-center pointer-events-none"
          style={{ paddingLeft: SECONDARY_GAP }}
        >
          <AnimatePresence onExitComplete={() => { if (!showSecondary) setSecondaryExiting(false); }}>
            {showSecondary && (
              <motion.div
                key="secondary-island"
                initial={{ scale: 0.3, opacity: 0 }}
                animate={{ scale: 1, opacity: 1 }}
                // Springs in, eases out fast — same asymmetry as the content
                // morph. A spring on exit asymptotes and reads as a lag.
                exit={{ scale: 0.3, opacity: 0, transition: { duration: 0.15, ease: EASE_IN } }}
                transition={reduceMotion ? { duration: 0.2, ease: "easeOut" } : SHAPE_SPRING}
                // Not role="status": that implies aria-live, and the content is
                // a percentage that ticks 1→100, so it would announce ~100
                // times per track. A labelled graphic is reachable without the
                // spam; it's a passive background indicator, nothing to act on.
                role="img"
                aria-label={secondaryLabel}
                title={secondaryLabel}
                className="relative flex items-center justify-center rounded-full shrink-0"
                style={{
                  width: SECONDARY_SIZE,
                  height: SECONDARY_SIZE,
                  backgroundColor: "#000000",
                  // Grow out of the island's edge rather than from thin air.
                  transformOrigin: "left center",
                }}
              >
                <svg viewBox={`0 0 ${SECONDARY_SIZE} ${SECONDARY_SIZE}`} className="absolute inset-0 w-full h-full" style={{ transform: "rotate(-90deg)" }}>
                  <circle cx={SECONDARY_SIZE / 2} cy={SECONDARY_SIZE / 2} r={SECONDARY_R} fill="none" stroke="rgba(255,255,255,0.12)" strokeWidth="2.5" />
                  <circle
                    cx={SECONDARY_SIZE / 2} cy={SECONDARY_SIZE / 2} r={SECONDARY_R} fill="none"
                    stroke={activeGlowColorHex} strokeWidth="2.5" strokeLinecap="round"
                    strokeDasharray={SECONDARY_C}
                    strokeDashoffset={SECONDARY_C * (prefetch.isIndeterminate ? 0.7 : 1 - prefetch.nextTrackProgress / 100)}
                    style={{ transition: "stroke-dashoffset 0.3s ease-out" }}
                  />
                </svg>
                <span className="text-[10px] font-black tabular-nums text-white/90">
                  {prefetch.isIndeterminate ? <Loader2 className="w-4 h-4 motion-safe:animate-spin" /> : prefetch.nextTrackProgress}
                </span>
              </motion.div>
            )}
          </AnimatePresence>
        </div>
        </motion.div>
      </div>
    </>
  );
}
