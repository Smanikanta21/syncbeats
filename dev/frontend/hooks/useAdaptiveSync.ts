"use client";

import { useRef, useState, useCallback } from 'react';
import { sortedMedian } from '../lib/syncClock';
import { Socket } from 'socket.io-client';

// ─── Types ───────────────────────────────────────────────────────────────────

export type NetworkQuality = 'excellent' | 'good' | 'fair' | 'poor';

export interface AdaptiveParams {
  NTP_SAMPLE_COUNT:        number;
  NTP_RTT_GATE_MS:         number;
  NTP_PING_GAP_MS:         number;
  NTP_RESYNC_INTERVAL_MS:  number;
  DRIFT_CHECK_INTERVAL_MS: number;
  DRIFT_HARD_SEEK_MS:      number;
}

export interface UseAdaptiveSyncReturn {
  /** Mutable ref containing current adaptive params — read without causing re-renders */
  paramsRef:      React.MutableRefObject<AdaptiveParams>;
  /** Reactive quality tier — useful for UI (signal bars, debug overlay) */
  networkQuality: NetworkQuality;
  /**
   * Call after each NTP burst with all raw RTT values (including rejected ones).
   * This classifies network quality, EWMA-blends params, and reports stats to server.
   */
  reportBurst:    (rttSamples: number[], roomId: string) => void;
}

// ─── Parameter table ─────────────────────────────────────────────────────────
//
// Design rationale for poor vs excellent:
//  • Poor links get fewer probes and a wider correction threshold so jitter
//    does not trigger repeated audible seeks on that device.
//  • Fewer NTP samples on poor links avoids hammering a congested connection.
//  • Wider RTT gate stops perfectly valid slow pings from being thrown away.

const PARAM_TABLE: Record<NetworkQuality, AdaptiveParams> = {
  excellent: {
    NTP_SAMPLE_COUNT:        7,
    NTP_RTT_GATE_MS:         150,    // Tight gate on a fast link
    NTP_PING_GAP_MS:         20,
    NTP_RESYNC_INTERVAL_MS:  10_000,
    DRIFT_CHECK_INTERVAL_MS: 250,    // Four checks per second while visible
    DRIFT_HARD_SEEK_MS:      20,     // Crossfade seek if >20 ms off (avoids long echo/phasing)
  },
  good: {
    NTP_SAMPLE_COUNT:        7,
    NTP_RTT_GATE_MS:         250,
    NTP_PING_GAP_MS:         40,
    NTP_RESYNC_INTERVAL_MS:  12_000,
    DRIFT_CHECK_INTERVAL_MS: 350,
    DRIFT_HARD_SEEK_MS:      25,
  },
  fair: {
    NTP_SAMPLE_COUNT:        5,
    NTP_RTT_GATE_MS:         400,
    NTP_PING_GAP_MS:         60,
    NTP_RESYNC_INTERVAL_MS:  15_000,
    DRIFT_CHECK_INTERVAL_MS: 600,
    DRIFT_HARD_SEEK_MS:      35,
  },
  poor: {
    NTP_SAMPLE_COUNT:        4,      // Small bursts avoid adding load on a poor link
    NTP_RTT_GATE_MS:         600,    // Accept slow-but-valid pings
    NTP_PING_GAP_MS:         100,
    NTP_RESYNC_INTERVAL_MS:  20_000,
    DRIFT_CHECK_INTERVAL_MS: 1_000,  // Lower wakeups on unstable/slow links
    DRIFT_HARD_SEEK_MS:      50,
  },
};

// How quickly to blend toward a new tier (0 = never adapt, 1 = snap immediately).
// 0.35 means roughly 3-4 bursts to fully transition → smooth, no oscillation.
const EWMA_ALPHA = 0.35;

// ─── Helpers ─────────────────────────────────────────────────────────────────

export function classifyQuality(medianRtt: number, jitter: number): NetworkQuality {
  if (medianRtt < 30  && jitter < 5)  return 'excellent';
  if (medianRtt < 80  && jitter < 15) return 'good';
  if (medianRtt < 200 && jitter < 40) return 'fair';
  return 'poor';
}

function ewmaBlend(current: number, target: number, alpha: number): number {
  return alpha * target + (1 - alpha) * current;
}

// ─── Hook ────────────────────────────────────────────────────────────────────

export function useAdaptiveSync(socket: Socket): UseAdaptiveSyncReturn {
  // Start at 'good' — a conservative default until we have real measurements.
  const paramsRef    = useRef<AdaptiveParams>({ ...PARAM_TABLE.good });
  // Carry fractional progress across bursts. Rounding each intermediate step
  // leaves the sample count stuck at five when the target is four.
  const sampleCount = useRef(PARAM_TABLE.good.NTP_SAMPLE_COUNT);
  const qualityRef   = useRef<NetworkQuality>('good');
  const [networkQuality, setNetworkQuality] = useState<NetworkQuality>('good');

  const reportBurst = useCallback((rttSamples: number[], roomId: string) => {
    if (rttSamples.length === 0) return;

    // Compute median RTT and IQR-based jitter from raw samples
    const sorted     = [...rttSamples].sort((a, b) => a - b);
    const medianRtt  = sortedMedian(sorted);
    const q1         = sorted[Math.floor(sorted.length * 0.25)];
    const q3         = sorted[Math.floor(sorted.length * 0.75)];
    const jitter     = q3 - q1;

    const newTier    = classifyQuality(medianRtt, jitter);
    const target     = PARAM_TABLE[newTier];
    const current    = paramsRef.current;

    // EWMA-blend all numeric params so there are no sudden jumps between tiers
    sampleCount.current = ewmaBlend(sampleCount.current, target.NTP_SAMPLE_COUNT, EWMA_ALPHA);
    paramsRef.current = {
      NTP_SAMPLE_COUNT:        Math.round(sampleCount.current),
      NTP_RTT_GATE_MS:         Math.round(ewmaBlend(current.NTP_RTT_GATE_MS,         target.NTP_RTT_GATE_MS,         EWMA_ALPHA)),
      NTP_PING_GAP_MS:         Math.round(ewmaBlend(current.NTP_PING_GAP_MS,         target.NTP_PING_GAP_MS,         EWMA_ALPHA)),
      NTP_RESYNC_INTERVAL_MS:  Math.round(ewmaBlend(current.NTP_RESYNC_INTERVAL_MS,  target.NTP_RESYNC_INTERVAL_MS,  EWMA_ALPHA)),
      DRIFT_CHECK_INTERVAL_MS: Math.round(ewmaBlend(current.DRIFT_CHECK_INTERVAL_MS, target.DRIFT_CHECK_INTERVAL_MS, EWMA_ALPHA)),
      DRIFT_HARD_SEEK_MS:      Math.round(ewmaBlend(current.DRIFT_HARD_SEEK_MS,      target.DRIFT_HARD_SEEK_MS,      EWMA_ALPHA)),
    };

    // Update reactive quality state only on tier transitions to avoid re-renders
    if (newTier !== qualityRef.current) {
      const prevTier = qualityRef.current;
      qualityRef.current = newTier;
      setNetworkQuality(newTier);
      console.log(
        `[AdaptiveSync] Tier: ${prevTier} → ${newTier} ` +
        `(RTT: ${medianRtt}ms, Jitter: ${jitter}ms) | ` +
        `hardSeek: ${paramsRef.current.DRIFT_HARD_SEEK_MS}ms, ` +
        `resync: ${paramsRef.current.NTP_RESYNC_INTERVAL_MS}ms`
      );
    }

    // Report stats to server so other participants can see this device's link quality
    if (socket.connected) socket.volatile.emit('sync:stats', { roomId, latency: medianRtt, jitter });
  }, [socket]);

  return { paramsRef, networkQuality, reportBurst };
}
