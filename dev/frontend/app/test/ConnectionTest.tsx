'use client';

import { useEffect, useRef, useState } from 'react';
import { Activity } from 'lucide-react';
import { getSocket } from '@/lib/socket';
import { estimateClockSample, probeClock, selectClockOffset, sortedMedian } from '@/lib/syncClock';

export default function ConnectionTest() {
  const active = useRef<AbortController | null>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('Measures the server connection without starting playback.');
  const [results, setResults] = useState<number[] | null>(null);
  useEffect(() => () => active.current?.abort(), []);

  async function measure() {
    if (active.current) return;
    const controller = new AbortController();
    active.current = controller;
    setBusy(true);
    setResults(null);
    setMessage('Connecting…');
    const socket = getSocket();
    const samples = [];
    try {
      if (!socket.connected) {
        socket.connect();
        for (let i = 0; i < 80 && !socket.connected && !controller.signal.aborted; i++) {
          await new Promise(resolve => setTimeout(resolve, 100));
        }
      }
      for (let i = 0; i < 8 && socket.connected && !controller.signal.aborted; i++) {
        setMessage(`Checking connection · ${i + 1} of 8`);
        const sample = estimateClockSample(await probeClock(socket, 2000, controller.signal));
        if (Number.isFinite(sample.rttMs) && sample.rttMs >= 0) samples.push(sample);
      }
      if (controller.signal.aborted) return;
      const rtts = samples.map(s => s.rttMs).sort((a, b) => a - b);
      const offset = selectClockOffset(samples, 250, true);
      if (rtts.length < 4 || offset === null) {
        setMessage('Too few replies. Check your connection and try again.');
        return;
      }
      const jitter = rtts[Math.floor(rtts.length * 0.75)] - rtts[Math.floor(rtts.length * 0.25)];
      setResults([sortedMedian(rtts), jitter, offset]);
      setMessage(`${samples.length} of 8 replies · Times in milliseconds`);
    } finally {
      active.current = null;
      if (!controller.signal.aborted) setBusy(false);
    }
  }

  return (
    <section className="rounded-3xl border border-foreground/15 bg-background/60 p-5">
      <div className="flex items-center justify-between gap-2">
        <h2 className="flex items-center gap-2 font-semibold"><Activity size={18} aria-hidden /> Network</h2>
        <button type="button" disabled={busy} onClick={measure}
          className="min-h-11 rounded-full bg-foreground px-4 text-sm font-medium text-background disabled:opacity-60">
          {busy ? 'Testing…' : results ? 'Test again' : 'Run test'}
        </button>
      </div>
      <dl className="my-5 grid grid-cols-3 gap-2">
        {['Round trip', 'Jitter', 'Clock offset'].map((name, i) => (
          <div key={name}>
            <dt className="text-xs text-foreground/60">{name}</dt>
            <dd className="mt-1 text-xl font-semibold tabular-nums">{results ? results[i].toFixed(1) : '—'}</dd>
          </div>
        ))}
      </dl>
      <p role="status" className="text-xs leading-5 text-foreground/70">{message}</p>
    </section>
  );
}
