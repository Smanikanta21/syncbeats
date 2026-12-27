"use client";

import { useEffect, useRef, useState, useCallback } from "react";
import { getRestUrl } from '../lib/api';
import { renderSchedule, scheduleArrival } from '../lib/playbackTiming';
import { observeAudioOutput } from '../lib/audioOutputState';
import { outputPlaybackPosition } from '../lib/audioOutputClock';
import { getWebTorrentClient } from '../lib/webtorrent';
import { MemoryChunkStore } from '../lib/memoryChunkStore';
import { getTrackThumbnailUrl } from '../lib/colorExtractor';
import { attachCatalogStream, isStreamTrack, type StreamPhase } from '../lib/catalogStream';
import { ytId } from '../lib/youtube';
import { isSameTrack } from '../lib/trackIdentity';
import { downloadTrack, trackDownloads } from '../lib/trackDownload';
import type { PlaybackSchedulePayload } from '../lib/types';

export interface RoomMediaCommands {
  play: () => void;
  pause: () => void;
  seek: (positionMs: number) => void;
  next: () => void;
  previous: () => void;
}

export interface AudioPlayerState {
  isPlaying:     boolean;
  isReady:       boolean;
  isBuffering:   boolean;
  streamPhase: StreamPhase;
  retryIn: number;
  downloadProgress: number;
  downloadIndeterminate: boolean;
  hasTrack:      boolean;       
  audioUnlocked: boolean;
  outputFailed: boolean;
  mediaBlocked: boolean;
  currentTime:   number;       
  duration:      number;       
  progress:      number;       
  volume:        number;       
  trackUrl:      string | null;
  trackTitle:    string;
  trackArtist:   string;
  error:         string | null;
  outputLatency: number;
  manualLatency: number;
  isLatencyAutoDetected: boolean;
  outputDeviceName: string | null;
  outputDeviceType: string | null;
}

interface UseAudioPlayerReturn extends AudioPlayerState {
  play:        () => void;
  pause:       () => void;
  toggle:      () => void;
  seek:        (time: number) => void;
  seekPct:     (pct: number) => void;
  setVolume:   (volume: number | ((prev: number) => number)) => void;
  getVolume:   () => number;
  toggleMute:  () => number;
  setTrack:    (url: string, title?: string, artist?: string) => void;
  retryTrack:  () => void;
  clearTrack:  () => void;
  isReadyForTrack: (url: string | null) => boolean;
  setPlaybackInstance: (id: string | null, startEpoch?: number) => void;
  setRoomCommands: (commands: RoomMediaCommands | null) => void;
  cancelPendingStart: () => void;
  unlockAudio: () => void;
  setManualLatency: (latency: number) => void;
  scheduleStart: (payload: any, clockOffset: number) => Promise<void>;
  playNow:     (expectedPosition: number) => void;
  pauseAt:     (position: number) => void;
  getTruePosition: () => number;
  getOutputPosition: () => number | null;
  setPlaybackRate: (rate: number) => void;
  audioEl:     HTMLAudioElement | null;
  audioCtx?:   AudioContext | null;
  gainNode?:   GainNode | null;
  /**
   * Last node of the EQ chain. Spatial audio splices itself in *between* this
   * and `analyserNode` so the signal is panned in series rather than duplicated
   * alongside the dry path.
   */
  eqOutputNode?: AudioNode | null;
  /** Analyser feeding the destination — the far side of the spatial splice. */
  analyserNode?: AnalyserNode | null;
  getAudioData: () => number;
  getRawAudioData: () => Uint8Array | null;
  eqGains: number[];
  setEqBand: (index: number, gain: number) => void;
  setAllEqBands: (gains: number[]) => void;
  prefetchTrack?: (url: string) => void;
}

export function formatTime(seconds: number): string {
  if (!isFinite(seconds) || seconds < 0) return "00:00";
  const m = Math.floor(seconds / 60);
  const s = Math.floor(seconds % 60);
  return `${m.toString().padStart(2, "0")}:${s.toString().padStart(2, "0")}`;
}

export function useAudioPlayer(): UseAudioPlayerReturn {

  const [isPlaying,   setIsPlaying]   = useState(false);
  const isPlayingRef = useRef(false); // mirror of isPlaying that's always fresh (no closure staleness)
  const [isReady,     setIsReady]     = useState(false);
  const [isBuffering, setIsBuffering] = useState(false);
  const [downloadProgress, setDownloadProgress] = useState(0);
  const [downloadIndeterminate, setDownloadIndeterminate] = useState(false);
  const [currentTime, setCurrentTime] = useState(0);
  const [duration,    setDuration]    = useState(0);
  const [volume,      setVolumeState] = useState(100);
  const volumeRef = useRef(100);
  const previousVolumeRef = useRef(100);
  const [trackUrl,    setTrackUrl]    = useState<string | null>(null);
  const [trackTitle,  setTrackTitle]  = useState("");
  const [trackArtist, setTrackArtist] = useState("");
  const [audioUnlocked, setAudioUnlocked] = useState(false);
  const [outputFailed, setOutputFailed] = useState(false);
  const [mediaBlocked, setMediaBlocked] = useState(false);
  const [error,       setError]       = useState<string | null>(null);
  const [streamPhase, setStreamPhase] = useState<StreamPhase>('connecting');
  const [retryIn, setRetryIn] = useState(0);
  const retryAt = useRef(0);
  useEffect(() => {
    if (!retryIn) return;
    const timer = setTimeout(() => setRetryIn(Math.max(0, Math.ceil((retryAt.current - Date.now()) / 1000))), 1000);
    return () => clearTimeout(timer);
  }, [retryIn]);
  const [loadAttempt, setLoadAttempt] = useState(0);

  const [outputLatency, setOutputLatencyState] = useState(0);
  const [manualLatency, setManualLatencyState] = useState(0);
  const [isLatencyAutoDetected, setIsLatencyAutoDetectedState] = useState(false);
  const [outputDeviceName, setOutputDeviceName] = useState<string | null>(null);
  const [outputDeviceType, setOutputDeviceType] = useState<string | null>(null);

  const outputLatencyRef = useRef(0);
  const manualLatencyRef = useRef(0);
  const isLatencyAutoDetectedRef = useRef(false);

  const setOutputLatency = useCallback((v: number) => { outputLatencyRef.current = v; setOutputLatencyState(v); }, []);
  const setManualLatency = useCallback((v: number) => {
    const value = Number.isFinite(v) ? v : 0;
    manualLatencyRef.current = value;
    setManualLatencyState(value);
  }, []);
  const setIsLatencyAutoDetected = useCallback((v: boolean) => { isLatencyAutoDetectedRef.current = v; setIsLatencyAutoDetectedState(v); }, []);

  const audioCtxRef = useRef<AudioContext | null>(null);
  const gainNodeRef = useRef<GainNode | null>(null);
  const analyserNodeRef = useRef<AnalyserNode | null>(null);
  const eqNodesRef = useRef<BiquadFilterNode[]>([]);
  const [eqGains, setEqGains] = useState<number[]>([0, 0, 0, 0, 0, 0, 0]); // 60, 200, 500, 1k, 3k, 8k, 16k Hz

  const sourceNodeRef = useRef<AudioBufferSourceNode | null>(null);
  const mediaElSourceRef = useRef<MediaElementAudioSourceNode | null>(null);
  const streamingAudioElRef = useRef<HTMLAudioElement | null>(null);

  const scheduleIdRef = useRef(0);
  const streamReadyRef = useRef(false);
  const streamTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const cancelStreamTimer = useCallback(() => {
    if (streamTimerRef.current !== null) clearTimeout(streamTimerRef.current);
    streamTimerRef.current = null;
  }, []);

  const audioBufferRef = useRef<AudioBuffer | null>(null);
  const trackUrlRef = useRef<string | null>(null);
  const fetchPromiseRef = useRef<Promise<AudioBuffer | null> | null>(null);
  const playbackRateRef = useRef<number>(1);

  const startTimeRef = useRef<number>(0);
  const pauseOffsetRef = useRef<number>(0);
  const pendingScheduleRef = useRef<{ payload: PlaybackSchedulePayload; clockOffset: number; id: number } | null>(null);
  const loadGenerationRef = useRef(0);
  const playbackInstanceRef = useRef<string | null>(null);
  const playbackEpochRef = useRef<number | null>(null);
  const activeScheduleKeyRef = useRef<string | null>(null);
  const roomCommandsRef = useRef<RoomMediaCommands | null>(null);
  const setRoomCommands = useCallback((commands: RoomMediaCommands | null) => { roomCommandsRef.current = commands; }, []);
  const setPlaybackInstance = useCallback((id: string | null, startEpoch?: number) => {
    if (playbackInstanceRef.current !== id || playbackEpochRef.current !== (startEpoch ?? null)) {
      scheduleIdRef.current++;
      cancelStreamTimer();
      pendingScheduleRef.current = null;
    }
    playbackInstanceRef.current = id;
    playbackEpochRef.current = startEpoch ?? null;
  }, [cancelStreamTimer]);
  const isReadyForTrack = useCallback((url: string | null) =>
    (streamReadyRef.current || !!audioBufferRef.current) && isSameTrack(url, trackUrlRef.current), []);
  const unlockTimeoutRef = useRef<number | null>(null);
  const cancelPendingStart = useCallback(() => {
    cancelStreamTimer();
    scheduleIdRef.current++;
    pendingScheduleRef.current = null;
  }, [cancelStreamTimer]);
  const activeFetchAbortRef = useRef<AbortController | null>(null);
  const pendingArrayBufferRef = useRef<ArrayBuffer | null>(null);

  const SILENT_MP3_URI = "data:audio/mp3;base64,SUQzBAAAAAAAI1RTU0UAAAAPAAADTGF2ZjU4Ljc2LjEwMAAAAAAAAAAAAAAA//OEAAAAAAAAAAAAAAAAAAAAAAAASW5mbwAAAA8AAAAEAAABIADAwMDAwMDAwMDAwMDAwMDAwMDAwMDAwMD////////////////////////////////////////////////////////////////";

  // Best-effort media-session anchoring; the browser still controls background suspension.
  const ensureBackgroundAudioSession = useCallback(() => {
    try {
      const session = (navigator as Navigator & { audioSession?: { type: string } }).audioSession;
      if (session) session.type = 'playback';
    } catch { /* Audio Session API is not available in every browser. */ }
    if (streamingAudioElRef.current && !isStreamTrack(trackUrlRef.current)) {
      if (!streamingAudioElRef.current.src || streamingAudioElRef.current.src === "") {
        streamingAudioElRef.current.src = SILENT_MP3_URI;
        streamingAudioElRef.current.loop = true;
      }
      if (streamingAudioElRef.current.src === SILENT_MP3_URI || isPlayingRef.current) {
        streamingAudioElRef.current.play().catch(() => {});
      }
    }
  }, []);

  // ── Audio Graph Setup ─────────────────────────────────────────────────────
  // setupAudioGraph creates the FULL chain: Gain → EQ[7] → Analyser → Destination.
  // It is called BOTH on initial mount AND in unlockAudio, so EQ is always wired.
  const setupAudioGraph = useCallback(() => {
    if (audioCtxRef.current) return; // already set up
    const AudioContextClass = window.AudioContext || (window as any).webkitAudioContext;
    if (!AudioContextClass) return;

    audioCtxRef.current = new AudioContextClass();
    gainNodeRef.current = audioCtxRef.current.createGain();
    analyserNodeRef.current = audioCtxRef.current.createAnalyser();
    analyserNodeRef.current.fftSize = 512;
    analyserNodeRef.current.smoothingTimeConstant = 0.2;
    analyserNodeRef.current.minDecibels = -95;
    analyserNodeRef.current.maxDecibels = -10;

    // Initialize streaming audio element with crossOrigin = "anonymous" to prevent Web Audio silence trap
    if (typeof window !== 'undefined' && !streamingAudioElRef.current) {
      const audioEl = new Audio();
      audioEl.crossOrigin = "anonymous";
      audioEl.style.display = "none";
      document.body.appendChild(audioEl);
      streamingAudioElRef.current = audioEl;
    }

    // Connect HTMLAudioElement into Web Audio graph (ONLY ONCE per lifecycle to prevent InvalidStateError)
    if (streamingAudioElRef.current && gainNodeRef.current && !mediaElSourceRef.current) {
      try {
        mediaElSourceRef.current = audioCtxRef.current.createMediaElementSource(streamingAudioElRef.current);
        mediaElSourceRef.current.connect(gainNodeRef.current);
      } catch (err) {
        console.warn("[AudioPlayer] MediaElementSource initialization warning:", err);
      }
    }

    // Create 7-band EQ matching AudioEQ component frequencies (60Hz to 10kHz audible treble)
    const freqs = [60, 200, 500, 1000, 3000, 7000, 10000];
    const eqNodes = freqs.map((freq, i) => {
      const filter = audioCtxRef.current!.createBiquadFilter();
      if (i === 0) filter.type = 'lowshelf';
      else if (i === freqs.length - 1) filter.type = 'highshelf';
      else filter.type = 'peaking';
      filter.frequency.value = freq;
      // Q=1.41 for mid bands (musical octave width), 1.0 for shelves
      filter.Q.value = (i > 0 && i < freqs.length - 1) ? 1.41 : 1.0;
      filter.gain.value = 0;
      return filter;
    });
    eqNodesRef.current = eqNodes;
    // Wire: Gain → EQ[0..6] → Analyser → Destination
    gainNodeRef.current.connect(eqNodes[0]);
    for (let i = 0; i < eqNodes.length - 1; i++) {
      eqNodes[i].connect(eqNodes[i + 1]);
    }
    eqNodes[eqNodes.length - 1].connect(analyserNodeRef.current);
    analyserNodeRef.current.connect(audioCtxRef.current.destination);

    // Apply iOS latency fallback immediately, since enumerateDevices might be blocked on HTTP
    const outLat = audioCtxRef.current.outputLatency || 0;
    const baseLat = audioCtxRef.current.baseLatency || 0;
    let totalLat = outLat + baseLat;

    if (totalLat === 0 && typeof navigator !== 'undefined') {
      const isIOS = /iPad|iPhone|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
      const isMacSafari = /^((?!chrome|android).)*safari/i.test(navigator.userAgent);
      if (isIOS) totalLat = 0.045; // ~45ms typical iOS speaker latency
      else if (isMacSafari) totalLat = 0.035;
    }

    if (totalLat > 0) {
      setOutputLatency(totalLat);
      setIsLatencyAutoDetected(outLat > 0 || baseLat > 0);
    } else {
      setOutputLatency(0);
      setIsLatencyAutoDetected(false);
    }
  }, [setOutputLatency, setIsLatencyAutoDetected]);

  // Initialize AudioContext on mount with the full EQ graph
  useEffect(() => {
    if (typeof window !== 'undefined') {
      setupAudioGraph();
      const context = audioCtxRef.current;
      if (!context) return;
      return observeAudioOutput(context, (running, failed) => {
        setAudioUnlocked(running);
        setOutputFailed(failed);
      });
    }
  }, [setupAudioGraph]);

  const stopCurrentSource = useCallback(() => {
    setMediaBlocked(false);
    cancelStreamTimer();
    if (streamingAudioElRef.current) streamingAudioElRef.current.onended = null;
    isPlayingRef.current = false;
    activeScheduleKeyRef.current = null;
    pendingScheduleRef.current = null;
    if (unlockTimeoutRef.current) {
      clearTimeout(unlockTimeoutRef.current);
      unlockTimeoutRef.current = null;
    }
    if (sourceNodeRef.current) {
      sourceNodeRef.current.onended = null;
      try {
        sourceNodeRef.current.stop();
      } catch (e) {}
      try {
        sourceNodeRef.current.disconnect();
      } catch (e) {}
      sourceNodeRef.current = null;
    }
    if (streamingAudioElRef.current) {
      try {
        if (streamingAudioElRef.current.src === SILENT_MP3_URI) {
          streamingAudioElRef.current.pause();
        } else if (!streamingAudioElRef.current.src.startsWith('data:audio/')) {
          streamingAudioElRef.current.pause();
        }
      } catch (e) {}
    }
  }, [cancelStreamTimer]);

  const getTruePosition = useCallback(() => {
    // Use isPlayingRef (not isPlaying state) to avoid stale closure values.
    // React state is 1 render behind at the time of the pause click, which caused
    // getTruePosition to return an ~2s stale position when pausing.
    if (!isPlayingRef.current) return pauseOffsetRef.current;

    if (streamReadyRef.current && streamingAudioElRef.current) return streamingAudioElRef.current.currentTime;

    // For WebAudio, use the same clock (audioCtx.currentTime) that scheduled playback
    if (audioCtxRef.current) {
      const elapsed = Math.max(0, audioCtxRef.current.currentTime - startTimeRef.current) * playbackRateRef.current;
      return pauseOffsetRef.current + elapsed;
    }
    const elapsed = ((Date.now() - startTimeRef.current) / 1000) * playbackRateRef.current;
    return pauseOffsetRef.current + elapsed;
  }, []); // no deps — uses only refs, always fresh

  const getOutputPosition = useCallback(() => {
    if (!isPlayingRef.current || !audioBufferRef.current) return null;
    return outputPlaybackPosition(audioCtxRef.current, startTimeRef.current,
      pauseOffsetRef.current, playbackRateRef.current, performance.now());
  }, []);

  const setEqBand = useCallback((index: number, gain: number) => {
    if (eqNodesRef.current[index]) {
      // Clamp between -12 and +12 dB
      const clamped = Math.max(-12, Math.min(12, gain));
      eqNodesRef.current[index].gain.value = clamped;
      setEqGains(prev => {
        const next = [...prev];
        next[index] = clamped;
        return next;
      });
    }
  }, []);

  // Bulk-set all EQ bands at once (used by presets)
  const setAllEqBands = useCallback((gains: number[]) => {
    gains.forEach((gain, i) => {
      if (eqNodesRef.current[i]) {
        const clamped = Math.max(-12, Math.min(12, gain));
        eqNodesRef.current[i].gain.value = clamped;
      }
    });
    setEqGains(gains.map(g => Math.max(-12, Math.min(12, g))));
  }, []);

  const getAudioData = useCallback(() => {
    if (!analyserNodeRef.current || audioCtxRef.current?.state !== 'running') return 0;
    const dataArray = new Uint8Array(analyserNodeRef.current.frequencyBinCount);
    analyserNodeRef.current.getByteFrequencyData(dataArray);

    // Average the lower frequencies (bass) for the "beat" pulse
    let sum = 0;
    const sampleCount = 10;
    for (let i = 0; i < sampleCount; i++) {
      sum += dataArray[i];
    }
    const avg = sum / sampleCount;
    return avg / 255; // Normalized 0 to 1
  }, []);

  const getRawAudioData = useCallback(() => {
    if (!analyserNodeRef.current || audioCtxRef.current?.state !== 'running') return null;
    const dataArray = new Uint8Array(analyserNodeRef.current.frequencyBinCount);
    analyserNodeRef.current.getByteFrequencyData(dataArray);
    return dataArray;
  }, []);

  const unlockAudio = useCallback(() => {
    // setupAudioGraph is a no-op if already set up
    setupAudioGraph();
    ensureBackgroundAudioSession();
    detectOutputDevice();

    setAudioUnlocked(audioCtxRef.current?.state === 'running');

    if (audioCtxRef.current) {
      if (audioCtxRef.current.state !== 'running') {
        audioCtxRef.current.resume().then(() => setAudioUnlocked(audioCtxRef.current?.state === 'running')).catch((err) => {
          setAudioUnlocked(false);
          console.warn("Failed to resume AudioContext", err);
        });
      }
      try {
        // iOS Safari unlock: play a 1-sample silent buffer directly to destination
        const buffer = audioCtxRef.current.createBuffer(1, 1, 22050);
        const source = audioCtxRef.current.createBufferSource();
        source.buffer = buffer;
        source.connect(audioCtxRef.current.destination);
        source.start(0);
      } catch (e) {
        // Ignore if not permitted
      }
    }

    setTimeout(() => {
      const pending = pendingScheduleRef.current;
      if (pending) {
        // Check scheduleIdRef to ensure no pauseAt() was called while we waited
        const idBefore = pending.id;
        pendingScheduleRef.current = null;
        if (idBefore !== scheduleIdRef.current) return; // pauseAt was called, abort
        scheduleStartRef.current?.(pending.payload, pending.clockOffset);
      }
    }, 50);
  }, []);

  // ── Media Session Integration ─────────────────────
  useEffect(() => {
    if (typeof window === "undefined" || !("mediaSession" in navigator)) return;

    if (isPlaying) {
      navigator.mediaSession.playbackState = "playing";
    } else {
      navigator.mediaSession.playbackState = "paused";
    }
  }, [isPlaying]);

  // Re-assert lock screen playback state and background audio session when tab visibility changes or page shows
  useEffect(() => {
    if (typeof window === "undefined") return;

    const resumeIfNeeded = () => {
      if (!isPlayingRef.current && !pendingScheduleRef.current) return;
      const context = audioCtxRef.current;
      if (context && context.state !== 'running' && context.state !== 'closed') {
        void context.resume().then(() => {
          setAudioUnlocked(context.state === 'running');
        }).catch(() => setAudioUnlocked(false));
      }
      if (streamingAudioElRef.current && streamingAudioElRef.current.paused) {
        ensureBackgroundAudioSession();
      }
      if ("mediaSession" in navigator) {
        navigator.mediaSession.playbackState = isPlayingRef.current ? 'playing' : 'paused';
      }
    };

    const handleVisibility = () => {
      if (document.visibilityState === "visible") {
        resumeIfNeeded();
      }
    };

    const handlePageShow = (e: PageTransitionEvent) => {
      if (e.persisted || isPlayingRef.current) {
        resumeIfNeeded();
      }
    };

    document.addEventListener("visibilitychange", handleVisibility);
    window.addEventListener("pageshow", handlePageShow);
    return () => {
      document.removeEventListener("visibilitychange", handleVisibility);
      window.removeEventListener("pageshow", handlePageShow);
    };
  }, [ensureBackgroundAudioSession]);

  useEffect(() => {
    if (typeof window === "undefined" || !("mediaSession" in navigator)) return;

    if (trackTitle || trackUrl) {
      try {
        const thumbUrl = getTrackThumbnailUrl({ trackUrl: trackUrl ?? undefined });
        const artwork: MediaImage[] = thumbUrl
          ? [
              { src: thumbUrl, sizes: "512x512", type: "image/jpeg" },
              { src: thumbUrl, sizes: "256x256", type: "image/jpeg" },
              { src: thumbUrl, sizes: "96x96", type: "image/jpeg" },
            ]
          : [
              { src: "https://syncbeats.in/apple-touch-icon.png", sizes: "180x180", type: "image/png" },
            ];

        navigator.mediaSession.metadata = new MediaMetadata({
          title: trackTitle || "SyncBeats Track",
          artist: trackArtist || "SyncBeats Room",
          album: "SyncBeats",
          artwork,
        });
      } catch (e) {}
    }
  }, [trackTitle, trackArtist, trackUrl]);

  useEffect(() => {
    // A device error needs an explicit retry, not three attempts per tap.
    if (outputFailed || mediaBlocked) return;
    const unlock = () => unlockAudio();
    document.addEventListener('touchstart', unlock, { passive: true });
    document.addEventListener('click', unlock, { passive: true });
    document.addEventListener('pointerdown', unlock, { passive: true });
    return () => {
      document.removeEventListener('touchstart', unlock);
      document.removeEventListener('click', unlock);
      document.removeEventListener('pointerdown', unlock);
    };
  }, [unlockAudio, outputFailed, mediaBlocked]);

  const detectOutputDevice = useCallback(async () => {
    try {
      if (typeof navigator === "undefined" || !navigator.mediaDevices || !navigator.mediaDevices.enumerateDevices) return;
      const devices = await navigator.mediaDevices.enumerateDevices();
      const audioOutputs = devices.filter(d => d.kind === 'audiooutput');

      let activeDevice = audioOutputs.find(d => d.deviceId === 'default') || audioOutputs[0];

      if (audioCtxRef.current && typeof (audioCtxRef.current as any).sinkId === 'string') {
        const sinkId = (audioCtxRef.current as any).sinkId;
        if (sinkId) activeDevice = audioOutputs.find(d => d.deviceId === sinkId) || activeDevice;
      }

      if (activeDevice) {
        const label = activeDevice.label || "System Default";
        setOutputDeviceName(label);

        let type = 'speaker';
        const lowerLabel = label.toLowerCase();
        if (lowerLabel.includes('bluetooth') || lowerLabel.includes('airpods') || lowerLabel.includes('bose') || lowerLabel.includes('sony') || lowerLabel.includes('wh-') || lowerLabel.includes('wf-') || lowerLabel.includes('galaxy buds')) {
          type = 'bluetooth';
        } else if (lowerLabel.includes('headphone') || lowerLabel.includes('earpods') || lowerLabel.includes('headset')) {
          type = 'headphones';
        }
        setOutputDeviceType(type);
      }

      if (audioCtxRef.current) {
        const outLat = audioCtxRef.current.outputLatency || 0;
        const baseLat = audioCtxRef.current.baseLatency || 0;
        let totalLat = outLat + baseLat;

        // Fallback for iOS/Safari where latency is 0
        if (totalLat === 0) {
          const isIOS = /iPad|iPhone|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
          const isMacSafari = /^((?!chrome|android).)*safari/i.test(navigator.userAgent);
          if (isIOS) totalLat = 0.045; // ~45ms typical iOS speaker latency
          else if (isMacSafari) totalLat = 0.035;
        }

        if (totalLat > 0) {
          setOutputLatency(totalLat);
          setIsLatencyAutoDetected(outLat > 0 || baseLat > 0);
        } else {
          setOutputLatency(0);
          setIsLatencyAutoDetected(false);
        }
      }
    } catch (err) {
      console.warn("Could not enumerate devices", err);
    }
  }, []);

  useEffect(() => {
    if (typeof navigator !== "undefined" && navigator.mediaDevices) {
      navigator.mediaDevices.addEventListener('devicechange', detectOutputDevice);
      detectOutputDevice();
      return () => navigator.mediaDevices.removeEventListener('devicechange', detectOutputDevice);
    }
  }, [detectOutputDevice]);

  const fetchAndDecode = (url: string) => {
    if (fetchPromiseRef.current) return fetchPromiseRef.current;

    const generation = loadGenerationRef.current;
    const controller = new AbortController();
    activeFetchAbortRef.current?.abort();
    activeFetchAbortRef.current = controller;
    const isCurrent = () => generation === loadGenerationRef.current && !controller.signal.aborted && isSameTrack(url, trackUrlRef.current);
    const roomId = window.location.pathname.split('/').pop() || '';
    const reportProgress = (value: number | null) => {
      if (!isCurrent()) return;
      setDownloadIndeterminate(value == null);
      setDownloadProgress(value ?? 0);
    };
    trackDownloads.prioritize(url);
    const promise = (async () => {
      setIsReady(false);
      setIsBuffering(true);
      setDownloadProgress(0);
      setError(null);
      try {
        let arrayBuffer: ArrayBuffer = new ArrayBuffer(0);

        const adopted = trackDownloads.adopt(url, controller.signal, reportProgress);
        const { getTrack } = await import('../lib/memoryAudio');
        const cached = adopted ? (await adopted).blob : await getTrack(url);
        if (!isCurrent()) return null;
        if (cached) {
          reportProgress(100);
          arrayBuffer = await cached.arrayBuffer();
        } else if (ytId(url)) {
          // Online songs never use WebTorrent or the Socket.IO file relay.
          const result = await downloadTrack(url, roomId, {
            signal: controller.signal, priority: 'playback', onProgress: reportProgress,
          });
          if (!isCurrent()) return null;
          arrayBuffer = await result.blob.arrayBuffer();
        } else if (url.startsWith('magnet:')) {
          console.log('[WebTorrent] Downloading magnet URI...');
          const client = await getWebTorrentClient();
          if (!client) throw new Error("WebTorrent failed to load");

          const { getTrack, saveTrack } = await import('../lib/memoryAudio');
          const cachedBlob = await getTrack(url);

          if (cachedBlob) {
            console.log('[WebTorrent] Found cached track in IndexedDB! Seeding to swarm...');
            client.seed(cachedBlob, { store: MemoryChunkStore });
            arrayBuffer = await cachedBlob.arrayBuffer();
          } else {
            arrayBuffer = await new Promise<ArrayBuffer>((resolve, reject) => {
              let detach = () => {};
              let settled = false;
              const finish = (err?: unknown, data?: ArrayBuffer) => {
                if (settled) return;
                settled = true;
                clearTimeout(deadline);
                controller.signal.removeEventListener('abort', onAbort);
                detach();
                if (err) reject(err); else resolve(data!);
              };
              const onAbort = () => finish(new DOMException('Download cancelled', 'AbortError'));
              const deadline = setTimeout(() => finish(new Error('The track transfer timed out. Try again.')), 120_000);
              controller.signal.addEventListener('abort', onAbort, { once: true });
              if (controller.signal.aborted) { onAbort(); return; }
              const onTorrent = (torrent: any) => {
                if (settled || !isCurrent()) return;
                const file = torrent.files.find((f: any) => /\.(mp3|wav|m4a|ogg|flac)$/i.test(f.name));
                if (!file) { finish(new Error('No audio file found in torrent')); return; }
                const progress = () => { if (isCurrent()) reportProgress(Math.round(torrent.progress * 100)); };
                torrent.on('download', progress);
                detach = () => torrent.removeListener('download', progress);
                file.getBlob(async (err: unknown, blob: Blob) => {
                  if (settled || !isCurrent()) return;
                  if (err) { finish(err); return; }
                  try {
                    await saveTrack(url, blob);
                    if (!isCurrent()) { onAbort(); return; }
                    finish(undefined, await blob.arrayBuffer());
                  } catch (error) { finish(error); }
                });
              };
              const existing = client.get(url);
              if (existing) {
                if (existing.ready) onTorrent(existing);
                else {
                  const ready = () => onTorrent(existing);
                  existing.once('ready', ready);
                  detach = () => existing.removeListener('ready', ready);
                }
              } else client.add(url, { store: MemoryChunkStore }, onTorrent);
            });
          }
        } else if (url.startsWith('ws-p2p:')) {
          console.log('[WebSocket P2P] Requesting track from swarm...', url);
          const { getTrack, saveTrack } = await import('../lib/memoryAudio');
          const cachedBlob = await getTrack(url);

          if (cachedBlob) {
            console.log('[WebSocket P2P] Found track locally in IDB!');
            arrayBuffer = await cachedBlob.arrayBuffer();
          } else {
            const MAX_RETRIES      = 3;
            const RETRY_INTERVAL_MS = 8_000;  // Wait 8s per attempt
            const CHUNK_IDLE_MS    = 15_000;  // Reset timer if no chunk for 15s

            const abortCtrl = controller;
            const { signal } = abortCtrl;

            arrayBuffer = await new Promise<ArrayBuffer>((resolve, reject) => {
              if (signal.aborted) { reject(new DOMException('Aborted', 'AbortError')); return; }
              signal.addEventListener('abort', () => {
                socket.off('track:receive_chunk', onChunk);
                clearAllTimers();
                reject(new DOMException('Download cancelled — track changed', 'AbortError'));
              });

              const { getSocket } = require('../lib/socket');
              const socket = getSocket();
              const roomId = window.location.pathname.split('/').pop();

              const chunks: ArrayBuffer[] = [];
              const receivedIndices = new Set<number>();
              let expectedChunks = 0;
              let retryCount = 0;
              let idleTimeoutId: ReturnType<typeof setTimeout> | null = null;
              let retryTimeoutId: ReturnType<typeof setTimeout> | null = null;

              const clearAllTimers = () => {
                if (idleTimeoutId)  clearTimeout(idleTimeoutId);
                if (retryTimeoutId) clearTimeout(retryTimeoutId);
                idleTimeoutId = null;
                retryTimeoutId = null;
              };

              const failOrFallback = async (p2pErrMsg: string) => {
                socket.off('track:receive_chunk', onChunk);
                clearAllTimers();
                if (!isCurrent()) { reject(new DOMException('Download cancelled', 'AbortError')); return; }

                const videoId = ytId(url);
                if (!videoId) {
                  reject(new Error(p2pErrMsg));
                  return;
                }
                console.warn(
                  `[WebSocket P2P] No seeders found. Fetching CDN audio for videoId: ${videoId}`
                );

                try {
                  const result = await downloadTrack(url, roomId || '', {
                    signal, priority: 'playback', title: trackTitle, onProgress: reportProgress,
                  });
                  if (!isCurrent()) { reject(new DOMException('Download cancelled', 'AbortError')); return; }
                  resolve(await result.blob.arrayBuffer());
                } catch (fallbackErr) {
                  if (signal.aborted) {
                    reject(new DOMException('Download cancelled — track changed', 'AbortError'));
                  } else {
                    reject(new Error(
                      `P2P failed and YouTube re-download also failed: ${(fallbackErr as Error).message}`
                    ));
                  }
                }
              };

              const requestChunks = () => {
                if (!isCurrent()) return;
                console.log(`[WebSocket P2P] Requesting chunks (attempt ${retryCount + 1}/${MAX_RETRIES})...`);
                if (socket.connected) socket.emit('track:request_file', { roomId, trackUrl: url });

                retryTimeoutId = setTimeout(() => {
                  if (signal.aborted) return;
                  if (receivedIndices.size > 0) return; 
                  retryCount++;
                  if (retryCount < MAX_RETRIES) {
                    console.warn(`[WebSocket P2P] No response yet, retrying (${retryCount}/${MAX_RETRIES})...`);
                    requestChunks();
                  } else {
                    void failOrFallback(
                      'No other participant has this track cached. ' +
                      'Ask someone who was in the room originally to re-join so they can share it.'
                    );
                  }
                }, RETRY_INTERVAL_MS);
              };

              const resetIdleTimer = () => {
                if (idleTimeoutId) clearTimeout(idleTimeoutId);
                idleTimeoutId = setTimeout(() => {
                  if (receivedIndices.size < expectedChunks || expectedChunks === 0) {
                    void failOrFallback('Track transfer stalled — the seeding device may have disconnected.');
                  }
                }, CHUNK_IDLE_MS);
              };

              const onChunk = async (payload: any) => {
                if (payload.trackUrl !== url) return;
                if (!isCurrent()) return;
                if (!Number.isInteger(payload.totalChunks) || payload.totalChunks <= 0 || payload.totalChunks > 8192 ||
                    !Number.isInteger(payload.chunkIndex) || payload.chunkIndex < 0 || payload.chunkIndex >= payload.totalChunks) return;
                if (expectedChunks && expectedChunks !== payload.totalChunks) return;
                if (receivedIndices.has(payload.chunkIndex)) return;

                if (retryTimeoutId) { clearTimeout(retryTimeoutId); retryTimeoutId = null; }

                if (expectedChunks === 0 && payload.totalChunks) {
                  expectedChunks = payload.totalChunks;
                }

                receivedIndices.add(payload.chunkIndex);

                let bufferData: ArrayBuffer;
                if (payload.data instanceof ArrayBuffer) {
                  bufferData = payload.data;
                } else if (payload.data && payload.data.type === 'Buffer' && Array.isArray(payload.data.data)) {
                  bufferData = new Uint8Array(payload.data.data).buffer;
                } else if (payload.data instanceof Uint8Array) {
                  bufferData = new Uint8Array(payload.data).buffer;
                } else {
                  try {
                    bufferData = new Uint8Array(payload.data).buffer;
                  } catch (e) {
                    console.error('[WebSocket P2P] Fatal: Cannot parse payload data', payload.data);
                    bufferData = new ArrayBuffer(0);
                  }
                }

                chunks[payload.chunkIndex] = bufferData;

                if (receivedIndices.size === 1 && typeof document !== 'undefined') {
                  document.dispatchEvent(new CustomEvent('p2pDownloadStart', { detail: { total: expectedChunks } }));
                }

                if (expectedChunks > 0) {
                  const pct = Math.round((receivedIndices.size / expectedChunks) * 100);
                  reportProgress(pct);
                }

                if (receivedIndices.size === expectedChunks && expectedChunks > 0) {
                  socket.off('track:receive_chunk', onChunk);
                  clearAllTimers();

                  const totalLength = chunks.reduce((acc, c) => acc + (c?.byteLength || 0), 0);
                  const result = new Uint8Array(totalLength);
                  let off = 0;
                  for (let i = 0; i < expectedChunks; i++) {
                    if (chunks[i]) { result.set(new Uint8Array(chunks[i]), off); off += chunks[i].byteLength; }
                  }

                  const buffer = result.buffer;
                  try {
                    const blob = new Blob([buffer], { type: 'audio/mpeg' });
                    await saveTrack(url, blob);
                    console.log('[WebSocket P2P] Track downloaded and saved to IDB!');
                  } catch (e) {
                    console.error('[WebSocket P2P] Failed to save track to IDB:', e);
                  }

                  if (!isCurrent()) { reject(new DOMException('Download cancelled', 'AbortError')); return; }
                  resolve(buffer);
                } else {
                  resetIdleTimer();
                }
              };

              socket.on('track:receive_chunk', onChunk);
              requestChunks(); 
            });
          }
        } else {
          if (url.startsWith('spotify-lazy:')) throw new Error('This track is still being resolved.');
          const fetchStarted = performance.now();
          const result = await downloadTrack(url, roomId, {
            signal: controller.signal, priority: 'playback', title: trackTitle,
            onProgress: reportProgress,
          });
          arrayBuffer = await result.blob.arrayBuffer();
          console.info('[AudioPrepare]', { phase: 'fetch', durationMs: Math.round(performance.now() - fetchStarted), bytes: result.blob.size, cached: result.cached });
        }

        if (!isCurrent()) return null;
        if (!audioCtxRef.current) {
          pendingArrayBufferRef.current = arrayBuffer;
          return null;
        }

        // Release the compressed bytes reference before starting decode so the
        // browser can GC them. decodeAudioData transfers (detaches) the buffer
        // when called without .slice(0), so passing it directly frees the
        // original allocation as decode proceeds — no double-hold.
        pendingArrayBufferRef.current = null;

        let decodedData: AudioBuffer;
        try {
          // Pass arrayBuffer directly (no .slice(0)) so the Web Audio API
          // transfers it instead of copying — saves 6–8 MB at peak decode.
          const decodeStarted = performance.now();
          const byteLength = arrayBuffer.byteLength;
          decodedData = await audioCtxRef.current.decodeAudioData(arrayBuffer);
          console.info('[AudioPrepare]', { phase: 'decode', durationMs: Math.round(performance.now() - decodeStarted), bytes: byteLength, contextState: audioCtxRef.current.state });
        } catch (decodeErr) {
          if (!isCurrent()) return null;
          trackDownloads.forget(url);
          console.error('[AudioPlayer] Failed to decode audio data', decodeErr);
          setError("Playback Error: Failed to decode audio. Track may be blocked or corrupted.");
          setIsBuffering(false);
          setIsReady(false);
          // Do NOT store arrayBuffer back into pendingArrayBufferRef — it was
          // transferred (detached) by decodeAudioData, so the reference is dead.

          {
            const { removeTrack } = await import('../lib/memoryAudio');
            await removeTrack(url).catch(console.error);
          }

          return null;
        }
        if (!isCurrent()) return null;
        audioBufferRef.current = decodedData;
        pendingArrayBufferRef.current = null;
        setDuration(decodedData.duration);
        setIsReady(true);
        setIsBuffering(false);
        reportProgress(100);
        return decodedData;
      } catch (err) {
        if (!isCurrent() || (err instanceof DOMException && err.name === 'AbortError')) return null;
        setIsBuffering(false);
        console.error("Error fetching/decoding audio data", err);
        setError(err instanceof Error ? err.message : "Failed to load audio");
        return null;
      } finally {
        if (generation === loadGenerationRef.current) {
          fetchPromiseRef.current = null;
          activeFetchAbortRef.current = null;
        }
      }
    })();

    fetchPromiseRef.current = promise;
    return promise;
  };

  useEffect(() => {
    if (!trackUrl) {
      if (activeFetchAbortRef.current) {
        activeFetchAbortRef.current.abort();
        activeFetchAbortRef.current = null;
      }
      audioBufferRef.current = null;
      fetchPromiseRef.current = null;
      setDuration(0);
      setIsReady(false);
      pauseAt(0);
      return;
    }

    if (activeFetchAbortRef.current) {
      activeFetchAbortRef.current.abort();
      activeFetchAbortRef.current = null;
    }
    fetchPromiseRef.current = null;

    if (!isSameTrack(trackUrl, trackUrlRef.current)) return;
    const videoId = ytId(trackUrl);
    if (videoId && isStreamTrack(trackUrl)) {
      const media = streamingAudioElRef.current;
      if (!media || !mediaElSourceRef.current) {
        setError('This browser could not initialise audio playback.');
        setIsBuffering(false);
        return;
      }
      const generation = loadGenerationRef.current;
      const current = () => generation === loadGenerationRef.current;
      const roomId = window.location.pathname.split('/').pop() || '';
      const release = attachCatalogStream(media, getRestUrl(), roomId, videoId, {
        phase: phase => { if (current()) setStreamPhase(phase); },
        buffering: value => { if (current()) setIsBuffering(value); },
        duration: seconds => { if (current()) setDuration(seconds); },
        ready: () => {
          if (!current()) return;
          streamReadyRef.current = true;
          setIsReady(true);
        },
        failed: (message, cooldownMs) => {
          if (!current()) return;
          stopCurrentSource();
          streamReadyRef.current = false;
          setIsReady(false);
          setIsBuffering(false);
          setIsPlaying(false);
          retryAt.current = Date.now() + cooldownMs;
          setRetryIn(Math.ceil(cooldownMs / 1000));
          setError(message);
        },
      }, { refresh: loadAttempt > 0 });
      return () => {
        cancelStreamTimer();
        media.onended = null;
        streamReadyRef.current = false;
        release();
      };
    }
    void fetchAndDecode(trackUrl);

    return () => {
      if (activeFetchAbortRef.current) {
        activeFetchAbortRef.current.abort();
        activeFetchAbortRef.current = null;
      }
    };
  }, [trackUrl, loadAttempt, cancelStreamTimer, stopCurrentSource]);

  useEffect(() => {
    if (!audioUnlocked) return;
    if (!audioCtxRef.current) return;
    const pending = pendingArrayBufferRef.current;
    if (!pending) return;

    pendingArrayBufferRef.current = null;

    const generation = loadGenerationRef.current;
    // Pass directly (no .slice(0)) — transfers the buffer, avoids a copy
    audioCtxRef.current.decodeAudioData(pending)
      .then((decodedData) => {
        if (generation !== loadGenerationRef.current) return;
        audioBufferRef.current = decodedData;
        setDuration(decodedData.duration);
        setIsReady(true);
        setIsBuffering(false);
        setDownloadProgress(100);
        setDownloadIndeterminate(false);
        // Apply pending room schedule now that the buffer is ready
        const pendingSched = pendingScheduleRef.current;
        if (pendingSched) {
          const idBefore = pendingSched.id;
          pendingScheduleRef.current = null;
          if (idBefore !== scheduleIdRef.current) return; // pauseAt was called during decode, abort
          scheduleStartRef.current?.(pendingSched.payload, pendingSched.clockOffset);
        }
      })
      .catch((err) => {
        if (generation !== loadGenerationRef.current) return;
        console.error('[AudioPlayer] Deferred decode still failed:', err);
        setIsBuffering(false);
        setIsReady(false);
        setError(err instanceof Error ? err.message : 'Failed to decode audio');
      });
  }, [audioUnlocked]);

  useEffect(() => {
    if (gainNodeRef.current && audioCtxRef.current) {
      const targetGain = Math.max(0, Math.min(1, volume / 100));
      const currTime = audioCtxRef.current.currentTime;
      try {
        gainNodeRef.current.gain.cancelScheduledValues(currTime);
        gainNodeRef.current.gain.setValueAtTime(gainNodeRef.current.gain.value, currTime);
        gainNodeRef.current.gain.linearRampToValueAtTime(targetGain, currTime + 0.05);
      } catch (err) {
        gainNodeRef.current.gain.value = targetGain;
      }
    }
  }, [volume]);

  // When the buffer finishes decoding (isReady flips true), apply any pending
  // room schedule so synced playback starts automatically without another interaction.
  useEffect(() => {
    if (!isReady) return;
    const pending = pendingScheduleRef.current;
    if (!pending) return;
    // Capture schedule ID before consuming — if pauseAt() was called between
    // the schedule being saved and this effect firing, the ID will differ.
    const idBefore = pending.id;
    pendingScheduleRef.current = null;
    if (idBefore !== scheduleIdRef.current) return; // pauseAt was called, abort
    scheduleStartRef.current?.(pending.payload, pending.clockOffset);
  }, [isReady]);

  useEffect(() => {
    let intervalId: ReturnType<typeof setInterval> | undefined;
    const syncTime = () => {
      if (document.hidden || !audioCtxRef.current) return;
      setCurrentTime(getTruePosition());
    };
    if (isPlaying) {
      // 2Hz React tick cuts full-app re-renders in half; lyrics & progress bars read getTruePosition() at 60fps.
      intervalId = setInterval(syncTime, 500);
      document.addEventListener("visibilitychange", syncTime);
    }
    return () => {
      if (intervalId) clearInterval(intervalId);
      document.removeEventListener("visibilitychange", syncTime);
    };
  }, [isPlaying, getTruePosition]);

  const scheduleStartRef = useRef<((payload: any, clockOffset: number) => Promise<void>) | null>(null);

  const startStream = useCallback((position: number, key: string) => {
    const media = streamingAudioElRef.current;
    if (!media || !streamReadyRef.current) return;
    const id = scheduleIdRef.current;
    const sourceUrl = trackUrlRef.current;
    const instance = playbackInstanceRef.current;
    const target = Math.max(0, Math.min(media.duration || Infinity, position));
    media.onended = () => {
      if (!media.ended || activeScheduleKeyRef.current !== key) return;
      media.onended = null;
      activeScheduleKeyRef.current = null;
      isPlayingRef.current = false;
      pauseOffsetRef.current = media.currentTime;
      setCurrentTime(media.currentTime);
      setIsPlaying(false);
      setIsBuffering(false);
      document.dispatchEvent(new CustomEvent('audioEnded', { detail: { trackUrl: sourceUrl, playbackInstanceId: instance } }));
    };
    // Avoid a second decoder seek for sub-frame timer jitter after pre-seeking.
    if (Math.abs(media.currentTime - target) > 0.005) media.currentTime = target;
    media.playbackRate = 1;
    activeScheduleKeyRef.current = key;
    pauseOffsetRef.current = target;
    isPlayingRef.current = true;
    setIsPlaying(true);
    setCurrentTime(target);
    if (!media.paused) return;
    setIsBuffering(true);
    void media.play().then(() => {
      if (id === scheduleIdRef.current) setMediaBlocked(false);
      if (id === scheduleIdRef.current && !media.seeking && media.readyState >= 3) setIsBuffering(false);
    }).catch(err => {
      if (id !== scheduleIdRef.current || !streamReadyRef.current) return;
      isPlayingRef.current = false;
      activeScheduleKeyRef.current = null;
      setIsPlaying(false);
      setIsBuffering(false);
      if (err.name === 'NotAllowedError') {
        // The media is ready. Retry play() in the next explicit gesture without
        // requesting a new signed URL or issuing a room-wide play command.
        setMediaBlocked(true);
        return;
      }
      streamReadyRef.current = false;
      setIsReady(false);
      setMediaBlocked(false);
      setError('Couldn’t start audio');
    });
  }, []);

  const scheduleStart = useCallback(async (payload: PlaybackSchedulePayload, clockOffset: number) => {
    console.info('[AudioSchedule]', { ...scheduleArrival(payload, clockOffset, Date.now()), ready: streamReadyRef.current || !!audioBufferRef.current, contextState: audioCtxRef.current?.state ?? 'missing', visible: document.visibilityState === 'visible' });
    const key = payload.playbackInstanceId ?? String(payload.startEpoch);
    if (isPlayingRef.current && activeScheduleKeyRef.current === key &&
        isSameTrack(trackUrlRef.current, payload.trackUrl)) return;
    setPlaybackInstance(payload.playbackInstanceId ?? null, payload.startEpoch);
    const id = ++scheduleIdRef.current;
    const generation = loadGenerationRef.current;
    stopCurrentSource();
    if (!audioCtxRef.current) setupAudioGraph();
    const stillCurrent = () => id === scheduleIdRef.current && generation === loadGenerationRef.current &&
      (!payload.trackUrl || isSameTrack(trackUrlRef.current, payload.trackUrl));
    if (payload.trackUrl && !isSameTrack(trackUrlRef.current, payload.trackUrl)) return;

    let buffer = audioBufferRef.current;
    if (!buffer && fetchPromiseRef.current) buffer = await fetchPromiseRef.current;
    if (!stillCurrent()) return;
    if ((!buffer && !streamReadyRef.current) || !audioCtxRef.current) {
      pendingScheduleRef.current = { payload, clockOffset, id };
      return;
    }
    if (audioCtxRef.current.state !== 'running') {
      pendingScheduleRef.current = { payload, clockOffset, id };
      try {
        await audioCtxRef.current.resume();
        if (!stillCurrent() || (audioCtxRef.current.state as AudioContextState) !== 'running') return;
        setAudioUnlocked(true);
      } catch {
        if (stillCurrent()) setAudioUnlocked(false);
        return;
      }
    }
    if (!stillCurrent()) return;
    pendingScheduleRef.current = null;
    const context = audioCtxRef.current;
    if (!buffer) {
      const media = streamingAudioElRef.current!;
      const latency = outputLatencyRef.current + manualLatencyRef.current;
      const timing = () => renderSchedule(payload, Date.now() + clockOffset, 0, latency, media.duration || Infinity);
      const { start, position } = timing();
      // Seek while waiting for the room epoch, then account for any late timer.
      if (start > 0 && media.currentTime !== position) media.currentTime = position;
      const launch = () => {
        streamTimerRef.current = null;
        if (stillCurrent()) startStream(timing().position, key);
      };
      if (start > 0) streamTimerRef.current = setTimeout(launch, start * 1000);
      else launch();
      return;
    }
    const source = context.createBufferSource();
    source.buffer = buffer;
    source.connect(gainNodeRef.current!);
    const sourceUrl = trackUrlRef.current;
    const instance = payload.playbackInstanceId ?? null;
    source.onended = () => {
      if (sourceNodeRef.current !== source) return;
      source.onended = null;
      source.disconnect();
      sourceNodeRef.current = null;
      activeScheduleKeyRef.current = null;
      isPlayingRef.current = false;
      pauseOffsetRef.current = buffer!.duration;
      setIsPlaying(false);
      setCurrentTime(buffer!.duration);
      document.dispatchEvent(new CustomEvent('audioEnded', { detail: { trackUrl: sourceUrl, playbackInstanceId: instance } }));
    };
    const latency = outputLatencyRef.current + manualLatencyRef.current;
    const { start, position } = renderSchedule(payload, Date.now() + clockOffset, context.currentTime, latency, buffer.duration);
    source.start(start, position);
    sourceNodeRef.current = source;
    activeScheduleKeyRef.current = key;
    playbackRateRef.current = 1;
    startTimeRef.current = start;
    pauseOffsetRef.current = position;
    isPlayingRef.current = true;
    setIsPlaying(true);
    setCurrentTime(position);
    ensureBackgroundAudioSession();
  }, [stopCurrentSource, setupAudioGraph, setPlaybackInstance, ensureBackgroundAudioSession, startStream]);

  scheduleStartRef.current = scheduleStart;

  const playNow = useCallback((expectedPosition: number) => {
    if (audioCtxRef.current?.state !== 'running') return;
    if (streamReadyRef.current) {
      cancelPendingStart();
      startStream(expectedPosition, playbackInstanceRef.current ?? String(playbackEpochRef.current));
      return;
    }
    if (!audioBufferRef.current) return;
    scheduleIdRef.current++;
    stopCurrentSource();
    const buffer = audioBufferRef.current;
    const source = audioCtxRef.current.createBufferSource();
    source.buffer = buffer;
    source.connect(gainNodeRef.current!);
    const sourceUrl = trackUrlRef.current;
    const instance = playbackInstanceRef.current;
    source.onended = () => {
      if (sourceNodeRef.current !== source) return;
      source.onended = null;
      source.disconnect();
      sourceNodeRef.current = null;
      activeScheduleKeyRef.current = null;
      isPlayingRef.current = false;
      pauseOffsetRef.current = buffer.duration;
      setIsPlaying(false);
      setCurrentTime(buffer.duration);
      document.dispatchEvent(new CustomEvent('audioEnded', { detail: { trackUrl: sourceUrl, playbackInstanceId: instance } }));
    };
    const position = Math.max(0, Math.min(buffer.duration, expectedPosition));
    source.start(0, position);
    sourceNodeRef.current = source;
    activeScheduleKeyRef.current = instance ?? String(playbackEpochRef.current);
    playbackRateRef.current = 1;
    startTimeRef.current = audioCtxRef.current.currentTime;
    pauseOffsetRef.current = position;
    isPlayingRef.current = true;
    setIsPlaying(true);
    setCurrentTime(position);
    ensureBackgroundAudioSession();
  }, [stopCurrentSource, ensureBackgroundAudioSession, startStream, cancelPendingStart]);

  const pauseAt = useCallback((position: number) => {
    scheduleIdRef.current += 1;
    pendingScheduleRef.current = null;
    stopCurrentSource();
    isPlayingRef.current = false;
    setIsPlaying(false);
    pauseOffsetRef.current = position;
    setCurrentTime(position);
    if (streamReadyRef.current) setIsBuffering(false);
  }, [stopCurrentSource]);

  const play = useCallback(() => {
    if (!isPlayingRef.current) playNow(pauseOffsetRef.current);
  }, [playNow]);

  const pause = useCallback(() => {
    // Read position from refs — NOT from React state — to avoid stale closure values.
    if (isPlayingRef.current) pauseAt(getTruePosition());
  }, [pauseAt, getTruePosition]);

  const toggle = useCallback(() => {
    if (isPlayingRef.current) pause();
    else play();
  }, [play, pause]);

  const seek = useCallback((time: number) => {
    if (isPlayingRef.current) playNow(time);
    else pauseAt(time);
  }, [playNow, pauseAt]);

  const seekPct = useCallback((pct: number) => {
    const time = pct * duration;
    seek(time);
  }, [seek, duration]);

  // Set action handlers (play, pause, seekto)
  useEffect(() => {
    if (typeof window === "undefined" || !("mediaSession" in navigator)) return;

    const setHandler = (action: MediaSessionAction, handler: MediaSessionActionHandler | null) => {
      try {
        navigator.mediaSession.setActionHandler(action, handler);
      } catch (e) {}
    };

    setHandler("play", () => {
      if (roomCommandsRef.current) roomCommandsRef.current.play();
      else if (!isPlayingRef.current) play();
    });
    setHandler("pause", () => {
      if (roomCommandsRef.current) roomCommandsRef.current.pause();
      else if (isPlayingRef.current) pause();
    });
    setHandler("seekto", (details) => {
      if (details.seekTime != null) {
        if (roomCommandsRef.current) roomCommandsRef.current.seek(details.seekTime * 1000);
        else seek(details.seekTime);
      }
    });
    setHandler('nexttrack', () => roomCommandsRef.current?.next());
    setHandler('previoustrack', () => roomCommandsRef.current?.previous());
    return () => {
      for (const action of ['play', 'pause', 'seekto', 'nexttrack', 'previoustrack'] as MediaSessionAction[]) setHandler(action, null);
    };
  }, [play, pause, seek]);

  // Update OS System Media Control Position State slider (once per whole second)
  const mediaSessionSecond = Math.floor(Math.max(0, currentTime));
  useEffect(() => {
    if (typeof window === "undefined" || !("mediaSession" in navigator)) return;
    if (!("setPositionState" in navigator.mediaSession)) return;

    if (duration > 0 && Number.isFinite(duration) && Number.isFinite(mediaSessionSecond)) {
      try {
        navigator.mediaSession.setPositionState({
          duration: Math.max(0, duration),
          playbackRate: 1,
          position: Math.min(mediaSessionSecond, duration),
        });
      } catch (e) {}
    }
  }, [mediaSessionSecond, duration]);

  const setPlaybackRate = useCallback((rate: number) => {
    if (streamReadyRef.current && streamingAudioElRef.current) {
      streamingAudioElRef.current.playbackRate = rate;
      return;
    }
    // 1. Commit elapsed time at the OLD rate so getTruePosition() doesn't retroactively distort past time
    if (isPlayingRef.current) {
      if (audioCtxRef.current) {
        // Only rebase if the source has actually started. scheduleStart() can
        // queue a source up to ~800ms in the future (startTimeRef is a future
        // ctx time); rebasing to `now` here would discard that schedule and
        // make getTruePosition() report a position the audio hasn't reached.
        if (audioCtxRef.current.currentTime > startTimeRef.current) {
          const oldElapsed = (audioCtxRef.current.currentTime - startTimeRef.current) * playbackRateRef.current;
          pauseOffsetRef.current += oldElapsed;
          startTimeRef.current = audioCtxRef.current.currentTime;
        }
      } else {
        const oldElapsed = ((Date.now() - startTimeRef.current) / 1000) * playbackRateRef.current;
        pauseOffsetRef.current += oldElapsed;
        startTimeRef.current = Date.now();
      }
    }

    // 2. Apply new rate
    playbackRateRef.current = rate;
    if (sourceNodeRef.current) {
      sourceNodeRef.current.playbackRate.value = rate;
    }
  }, []);

  const setVolume = useCallback((nextVolume: number | ((prev: number) => number)) => {
    setVolumeState(prev => {
      const vol = typeof nextVolume === "function" ? nextVolume(prev) : nextVolume;
      const clamped = Math.max(0, Math.min(100, Math.round(vol)));
      volumeRef.current = clamped;
      return clamped;
    });
  }, []);

  const toggleMute = useCallback(() => {
    let newVol = 0;
    setVolumeState(prev => {
      if (prev > 0) {
        previousVolumeRef.current = prev;
        volumeRef.current = 0;
        newVol = 0;
        return 0;
      } else {
        volumeRef.current = previousVolumeRef.current;
        newVol = previousVolumeRef.current;
        return previousVolumeRef.current;
      }
    });
    return newVol;
  }, []);

  const getVolume = useCallback(() => volumeRef.current, []);

  const retryTrack = useCallback(() => {
    if (retryAt.current > Date.now() || !trackUrlRef.current || audioBufferRef.current || fetchPromiseRef.current || pendingArrayBufferRef.current) return;
    loadGenerationRef.current++;
    scheduleIdRef.current++;
    activeFetchAbortRef.current?.abort();
    retryAt.current = 0;
    setRetryIn(0);
    setStreamPhase('connecting');
    setError(null);
    streamReadyRef.current = false;
    setIsReady(false);
    setIsBuffering(true);
    setLoadAttempt(attempt => attempt + 1);
  }, []);

  const setTrack = useCallback((url: string, title = "Unknown Track", artist = "") => {
    if (!url) return;
    if (isSameTrack(url, trackUrlRef.current)) {
      setTrackTitle(title);
      setTrackArtist(artist);
      return;
    }
    loadGenerationRef.current++;
    scheduleIdRef.current++;
    activeFetchAbortRef.current?.abort();
    fetchPromiseRef.current = null;
    stopCurrentSource();
    setDownloadProgress(0);
    setDownloadIndeterminate(false);
    setIsPlaying(false);
    setIsReady(false);
    streamReadyRef.current = false;
    setIsBuffering(isStreamTrack(url));
    pauseOffsetRef.current = 0;
    setCurrentTime(0);
    retryAt.current = 0;
    setRetryIn(0);
    setStreamPhase('connecting');
    setError(null);
    audioBufferRef.current = null;
    pendingArrayBufferRef.current = null;
    setDuration(0); // don't report the previous track's length while the new one loads

    setLoadAttempt(0);
    trackUrlRef.current = url;
    setTrackUrl(url);
    setTrackTitle(title);
    setTrackArtist(artist);
  }, [stopCurrentSource]);

  const clearTrack = useCallback(() => {
    loadGenerationRef.current++;
    scheduleIdRef.current++;
    activeFetchAbortRef.current?.abort();
    activeFetchAbortRef.current = null;
    pendingArrayBufferRef.current = null;
    setIsReady(false);
    setIsBuffering(false);
    setDownloadProgress(0);
    setDownloadIndeterminate(false);
    setDuration(0);
    stopCurrentSource();
    streamReadyRef.current = false;
    trackUrlRef.current = null;
    setTrackUrl(null);
    setTrackTitle("");
    setTrackArtist("");
    retryAt.current = 0;
    setRetryIn(0);
    setStreamPhase('connecting');
    setError(null);
    setIsPlaying(false);
    setCurrentTime(0);
    pauseOffsetRef.current = 0;
    audioBufferRef.current = null;
    fetchPromiseRef.current = null;
  }, [stopCurrentSource]);

  const prefetchTrack = useCallback((url: string) => {
    if (!url || isStreamTrack(url)) return;

    if (url.startsWith('magnet:')) {
      getWebTorrentClient().then(async client => {
        if (!client) return;
        const { getTrack } = await import('../lib/memoryAudio');
        if (await getTrack(url)) return;

        const existing = client.get(url);
        if (!existing) {
          client.add(url, { store: MemoryChunkStore }, async (torrent: any) => {
             const file = torrent.files.find((f: any) => f.name.endsWith('.mp3') || f.name.endsWith('.wav'));
             if (file) {
                file.getBlob(async (err: any, blob: Blob) => {
                  if (!err) {
                    const { saveTrack } = await import('../lib/memoryAudio');
                    saveTrack(url, blob).catch(() => {});
                  }
                });
             }
          });
        }
      }).catch(() => {});
    } else {
      const absoluteUrl = (!url.startsWith('/') && !url.startsWith('http') && !url.startsWith('ws-p2p:') && !url.startsWith('blob:') && !url.startsWith('data:'))
        ? `${getRestUrl()}/${url}`
        : url.startsWith('/api/') ? url : url.startsWith('/') ? `${getRestUrl()}${url}` : url;
      const roomId = window.location.pathname.split('/').pop() || '';
      void downloadTrack(absoluteUrl, roomId, { priority: 'prefetch' }).catch(() => {});
    }
  }, []);

  const hasTrack = trackUrl !== null && trackUrl.length > 0;

  return {
    isPlaying, isReady, isBuffering, streamPhase, retryIn, downloadProgress, downloadIndeterminate, hasTrack, outputFailed, mediaBlocked,
    audioUnlocked: audioUnlocked && !outputFailed && !mediaBlocked,
    currentTime,
    duration,
    progress: duration > 0 ? (currentTime / duration) * 100 : 0,
    volume,
    trackUrl,
    trackTitle,
    trackArtist,
    error,
    outputLatency,
    manualLatency,
    isLatencyAutoDetected,
    outputDeviceName,
    outputDeviceType,
    eqGains,
    play,
    pause,
    toggle,
    seek,
    seekPct,
    setVolume,
    setTrack,
    retryTrack,
    clearTrack,
    isReadyForTrack,
    setPlaybackInstance,
    setRoomCommands,
    cancelPendingStart,
    unlockAudio,
    setManualLatency,
    scheduleStart, playNow, pauseAt,    getTruePosition, getOutputPosition,
    setPlaybackRate,
    audioEl: null,
    audioCtx: audioCtxRef.current,
    gainNode: gainNodeRef.current,
    eqOutputNode: eqNodesRef.current.length > 0 ? eqNodesRef.current[eqNodesRef.current.length - 1] : null,
    analyserNode: analyserNodeRef.current,
    getAudioData,
    getRawAudioData,
    setEqBand,
    setAllEqBands,
    prefetchTrack,
    getVolume,
    toggleMute
  };
}
