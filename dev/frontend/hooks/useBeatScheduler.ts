"use client";

import { useEffect, useState, useRef } from "react";
import { useBeatEngine, BeatEvent } from "../context/BeatContext";
import { useOptionalAudio } from "../context/AudioContext";
import { useRealtimeBeatDetector } from "./useRealtimeBeatDetector";
import { useSyncInfo } from "../context/SyncContext";
import { getAuthToken } from "../lib/api";

export function useBeatScheduler(trackUrl?: string | null) {
  const { emitBeat } = useBeatEngine();
  const audioContext = useOptionalAudio();
  const { isRoomPlaying: isPlaying } = useSyncInfo();

  // YouTube and local tracks already supply FFT data through the visualizer.
  // A spotify-lazy placeholder contains a playlist row ID, not a Spotify ID.
  const spotifyId = trackUrl?.match(
    /^(?:spotify:track:|https?:\/\/open\.spotify\.com\/(?:intl-[^/]+\/)?track\/)([a-zA-Z0-9]{22})(?=[/?#&]|$)/,
  )?.[1];
  const [analysis, setAnalysis] = useState<{ id: string; events: BeatEvent[] } | null>(null);
  const cachedEvents = analysis && analysis.id === spotifyId ? analysis.events : null;
  const nextEventIdx = useRef(0);
  const rafRef = useRef(0);

  useEffect(() => {
    nextEventIdx.current = 0;
    if (!spotifyId || cachedEvents) return;

    const controller = new AbortController();
    const token = getAuthToken();
    fetch(`/api/spotify/audio-analysis?spotifyId=${spotifyId}`, {
      headers: token ? { Authorization: `Bearer ${token}` } : {},
      signal: controller.signal,
    })
      .then(res => res.ok ? res.json() : null)
      .then(data => {
        if (controller.signal.aborted || !Array.isArray(data?.events) || !data.events.length) return;
        setAnalysis({ id: spotifyId, events: data.events });
      })
      .catch(() => { /* The live detector remains active if analysis is unavailable. */ });

    return () => controller.abort();
  }, [spotifyId, cachedEvents]);

  // Schedule and emit pre-analyzed events based on AudioContext time
  useEffect(() => {
    if (!cachedEvents || !audioContext?.audioCtx) {
      return;
    }

    const checkAndEmit = () => {
      rafRef.current = requestAnimationFrame(checkAndEmit);

      if (!isPlaying || !audioContext.isPlaying) return;

      // This logic requires we know the "track start time" in the AudioContext timeline.
      // Usually, audioContext tracks how much of the song has played.
      // E.g., if the user seeks, the context must know.
      // We will assume audioContext exposes something like `getCurrentTimeMs()` or we use `positionMs` from room state
      // For precision, we use the `AudioContext.currentTime` coupled with the known track start time.

      const currentPosMs = audioContext.getTruePosition ? audioContext.getTruePosition() * 1000 : (audioContext.currentTime ? audioContext.currentTime * 1000 : 0);

      // Fast forward if we seeked
      while (
        nextEventIdx.current < cachedEvents.length &&
        cachedEvents[nextEventIdx.current].timestamp < currentPosMs - 200
      ) {
        nextEventIdx.current++;
      }

      // Emit if it's time
      while (
        nextEventIdx.current < cachedEvents.length &&
        cachedEvents[nextEventIdx.current].timestamp <= currentPosMs + 16 // lookahead 1 frame
      ) {
        emitBeat(cachedEvents[nextEventIdx.current]);
        nextEventIdx.current++;
      }
    };

    rafRef.current = requestAnimationFrame(checkAndEmit);
    return () => cancelAnimationFrame(rafRef.current);
  }, [cachedEvents, isPlaying, audioContext, emitBeat]);

  useRealtimeBeatDetector(!cachedEvents);
}
