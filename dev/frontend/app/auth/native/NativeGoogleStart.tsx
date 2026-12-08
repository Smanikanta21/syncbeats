'use client';
import { useEffect, useRef, useState } from 'react';
import { finishNativeGoogle, isNativeGoogleReturn, startNativeGoogle, type NativeGoogleRequest } from '../../../lib/nativeGoogle';

export default function NativeGoogleStart({ flow }: { flow: NativeGoogleRequest | null }) {
  const started = useRef(false);
  const [returning, setReturning] = useState(false);
  const [callback, setCallback] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (started.current) return;
    started.current = true;
    queueMicrotask(() => {
      if (isNativeGoogleReturn(window.location.hash)) {
        setReturning(true);
        void finishNativeGoogle().then(url => {
          setCallback(url);
          window.location.replace(url);
        }).catch(() => setError('This sign-in expired. Return to SyncBeats and try again.'));
      } else if (flow) {
        try { startNativeGoogle(flow); }
        catch { setError('Allow browser storage, then try again.'); }
      }
    });
  }, [flow]);

  return <main className="min-h-dvh flex items-center justify-center bg-background text-foreground px-6 py-12">
    <div className="w-full max-w-sm">
      <h1 className="text-3xl font-semibold tracking-tight mb-3">Sign in to SyncBeats</h1>
      {error ? <p role="alert" className="text-sm text-red-500">{error}</p> : <p role="status" className="text-sm leading-6 text-foreground/65 mb-8">
        {callback ? 'Returning to SyncBeats…' : returning ? 'Finishing sign-in…' : flow ? 'Opening Google…' : 'Return to the SyncBeats app to start sign-in.'}
      </p>}
      {callback && <a href={callback} className="underline underline-offset-4">Return to SyncBeats</a>}
    </div>
  </main>;
}
