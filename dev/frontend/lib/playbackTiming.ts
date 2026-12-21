export function scheduleArrival(payload: { startEpoch?: number | null; pauseOffset?: number; atEpoch?: number }, clockOffset: number, clientNow: number) {
  const intendedEpoch = payload.atEpoch ?? (payload.startEpoch ?? 0) + (payload.pauseOffset ?? 0) * 1000;
  const leadMs = intendedEpoch - (clientNow + clockOffset);
  return { leadMs: Math.round(leadMs), lateByMs: Math.round(Math.max(0, -leadMs)) };
}

/** Translate one server epoch to the local render clock, even after a delayed decode. */
export function renderSchedule(
  payload: { atEpoch: number; fromPosition: number },
  serverNowMs: number, contextTime: number, latencySeconds: number, duration: number,
) {
  const leadSeconds = (payload.atEpoch - serverNowMs) / 1000 - latencySeconds;
  return {
    start: contextTime + Math.max(0, leadSeconds),
    position: Math.max(0, Math.min(duration, payload.fromPosition + Math.max(0, -leadSeconds))),
  };
}
