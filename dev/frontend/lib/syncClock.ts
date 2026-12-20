export interface ClockSample {
  t0: number;
  t1: number;
  t2: number;
  t3: number;
}

/** Offset is server time minus client time; RTT excludes server processing. */
export function estimateClockSample({ t0, t1, t2, t3 }: ClockSample) {
  return {
    offsetMs: ((t1 - t0) + (t2 - t3)) / 2,
    rttMs: (t3 - t0) - (t2 - t1),
  };
}

/** Prefer the least delayed samples; a slow WAN can bootstrap without changing its adaptive gate. */
export function selectClockOffset(
  samples: { offsetMs: number; rttMs: number }[],
  rttGateMs: number,
  allowHighRtt = false,
): number | null {
  const valid = samples.filter(s => Number.isFinite(s.offsetMs) && Number.isFinite(s.rttMs) && s.rttMs >= 0);
  const gated = valid.filter(s => s.rttMs <= rttGateMs);
  // Only bootstrap from ungated samples. Once synchronized, retain the last
  // offset when a burst is entirely noisy, rather than moving the timeline.
  const candidates = gated.length ? gated : allowHighRtt ? valid : [];
  if (!candidates.length) return null;
  const sorted = [...candidates].sort((a, b) => a.rttMs - b.rttMs);
  const q1 = sorted[Math.floor(sorted.length * 0.25)].rttMs;
  const q3 = sorted[Math.floor(sorted.length * 0.75)].rttMs;
  const clean = sorted.filter(s => s.rttMs <= q3 + 1.5 * (q3 - q1));
  const offsets = clean.slice(0, Math.max(1, Math.ceil(clean.length * 0.35)))
    .map(s => s.offsetMs).sort((a, b) => a - b);
  return sortedMedian(offsets);
}

export function sortedMedian(values: number[]) {
  const mid = Math.floor(values.length / 2);
  return values.length % 2 ? values[mid] : (values[mid - 1] + values[mid]) / 2;
}

// Playback and the network graph use the same Socket.IO connection.
let sequence = 0;
export function probeClock(socket: import('socket.io-client').Socket, timeoutMs: number, signal?: AbortSignal) {
  return new Promise<ClockSample & { elapsedMs: number }>(resolve => {
    const seq = ++sequence;
    const t0 = Date.now();
    const perf0 = performance.now();
    const finish = (t1: number, t2: number) => {
      const elapsedMs = performance.now() - perf0;
      clearTimeout(timer);
      socket.off('sync:pong', onPong);
      socket.off('disconnect', cancel);
      signal?.removeEventListener('abort', cancel);
      resolve({ t0, t1, t2, t3: t0 + elapsedMs, elapsedMs });
    };
    const cancel = () => finish(NaN, NaN);
    const onPong = (pong: Omit<ClockSample, 't3'> & { seq: number }) => {
      if (pong?.seq !== seq || pong.t0 !== t0) return;
      if (!Number.isFinite(pong.t1) || !Number.isFinite(pong.t2) || pong.t2 < pong.t1) return;
      finish(pong.t1, pong.t2);
    };
    const timer = setTimeout(cancel, timeoutMs);
    if (!socket.connected || signal?.aborted) return cancel();
    socket.on('sync:pong', onPong);
    socket.on('disconnect', cancel);
    signal?.addEventListener('abort', cancel, { once: true });
    socket.emit('sync:ping', { t0, seq });
  });
}
