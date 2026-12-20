export const DEFAULT_PLAYBACK_LEAD_MS = 800;

/** RTT is a conservative delivery budget; one-way latency is not known. */
export function playbackLeadMs(samples: { latency?: number; jitter?: number }[]): number {
  let lead = DEFAULT_PLAYBACK_LEAD_MS;
  for (const sample of samples) {
    if (!Number.isFinite(sample.latency) || sample.latency! < 0 || sample.latency! > 5000) continue;
    const jitter = Number.isFinite(sample.jitter) ? Math.max(0, Math.min(1000, sample.jitter!)) : 0;
    lead = Math.max(lead, sample.latency! + jitter * 2 + 200);
  }
  return Math.min(2500, Math.ceil(lead));
}
