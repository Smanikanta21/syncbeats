"use client";

import { useEffect } from 'react';
import { getSocket } from '../lib/socket';
import { allAccountResources, parseAccountChange, publishAccountChange } from '../lib/accountChanges';

export function useAccountSync(token: string | null, accountId: string | undefined) {
  useEffect(() => {
    if (!token || !accountId) return;
    const socket = getSocket();
    let active = true;
    const subscribe = () => socket.emit('account:subscribe', { token }, (result: { ok?: boolean }) => {
      if (active) publishAccountChange(accountId, { resources: result?.ok ? allAccountResources : ['profile'] });
    });
    const changed = (value: unknown) => {
      const change = parseAccountChange(value);
      if (change) publishAccountChange(accountId, change);
    };
    socket.on('connect', subscribe);
    socket.on('account:changed', changed);
    if (socket.connected) subscribe(); else socket.connect();
    return () => {
      active = false;
      socket.off('connect', subscribe);
      socket.off('account:changed', changed);
      if (socket.connected) socket.emit('account:unsubscribe');
    };
  }, [token, accountId]);
}
