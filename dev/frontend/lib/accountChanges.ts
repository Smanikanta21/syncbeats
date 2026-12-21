export type AccountResource = 'playlists' | 'profile' | 'settings' | 'devices' | 'interests';
export type AccountChange = {
  resources: AccountResource[];
  playlistId?: string;
  action?: 'updated' | 'deleted';
  timestamp?: number;
};

const resources: AccountResource[] = ['playlists', 'profile', 'settings', 'devices', 'interests'];
const listeners = new Set<{ accountId: string; notify: (change: AccountChange) => void }>();

export function parseAccountChange(value: unknown): AccountChange | null {
  if (!value || typeof value !== 'object') return null;
  const change = value as AccountChange;
  if (!Array.isArray(change.resources) || !change.resources.length
    || change.resources.some(resource => !resources.includes(resource))) return null;
  return { resources: change.resources,
    playlistId: typeof change.playlistId === 'string' ? change.playlistId : undefined,
    action: change.action === 'deleted' ? 'deleted' : 'updated', timestamp: change.timestamp };
}

export function subscribeAccountChanges(accountId: string, notify: (change: AccountChange) => void) {
  const listener = { accountId, notify };
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

export function publishAccountChange(accountId: string, change: AccountChange) {
  for (const listener of listeners) if (listener.accountId === accountId) listener.notify(change);
}

export const allAccountResources = resources;

/** Coalesce bursts, and rerun if a write arrives during a fetch. */
export function createAccountRevalidator(refresh: (change?: AccountChange) => Promise<unknown> | unknown,
  canRefresh: () => boolean, delay = 60) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let running = false;
  let dirty = false;
  let disposed = false;
  let latest: AccountChange | undefined;
  const run = async () => {
    timer = undefined;
    if (disposed || !canRefresh()) return;
    dirty = false;
    running = true;
    const change = latest;
    latest = undefined;
    try { await refresh(change); } catch { /* The view retains data and reports its own fetch error. */ }
    finally {
      running = false;
      if (dirty && !disposed) trigger();
    }
  };
  const trigger = (change?: AccountChange) => {
    if (disposed) return;
    dirty = true;
    latest = change ?? latest;
    if (!running && !timer && canRefresh()) timer = setTimeout(run, delay);
  };
  return { trigger, dispose() { disposed = true; if (timer) clearTimeout(timer); } };
}
