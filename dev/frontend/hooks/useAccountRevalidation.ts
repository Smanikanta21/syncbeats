"use client";

import { useEffect, useLayoutEffect, useRef } from 'react';
import { createAccountRevalidator, subscribeAccountChanges, type AccountChange, type AccountResource } from '../lib/accountChanges';

export function useAccountRevalidation(accountId: string | undefined, resources: AccountResource[],
  refresh: (change?: AccountChange) => Promise<unknown> | unknown,
  { enabled = true, onOpen = true, viewKey = '' }: { enabled?: boolean; onOpen?: boolean; viewKey?: string } = {}) {
  const refreshRef = useRef(refresh);
  useLayoutEffect(() => { refreshRef.current = refresh; }, [refresh]);
  const key = resources.join(',');
  useEffect(() => {
    if (!accountId || !enabled) return;
    const watched = key.split(',');
    const revalidator = createAccountRevalidator(change => refreshRef.current(change), () => !document.hidden);
    const unsubscribe = subscribeAccountChanges(accountId, change => {
      if (change.resources.some(resource => watched.includes(resource))) revalidator.trigger(change);
    });
    const wake = () => revalidator.trigger();
    window.addEventListener('focus', wake);
    window.addEventListener('online', wake);
    document.addEventListener('visibilitychange', wake);
    if (onOpen) wake();
    return () => {
      unsubscribe();
      revalidator.dispose();
      window.removeEventListener('focus', wake);
      window.removeEventListener('online', wake);
      document.removeEventListener('visibilitychange', wake);
    };
  }, [accountId, key, enabled, onOpen, viewKey]);
}
