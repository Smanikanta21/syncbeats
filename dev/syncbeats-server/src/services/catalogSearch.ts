/** Literal substring input for Prisma's PostgreSQL ILIKE filter. */
export function searchTerm(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const term = raw.trim();
  if (!term || term.length > 200 || term.includes('\0')) return null;
  return term.replace(/[\\%_]/g, '\\$&');
}

export class CatalogBusy extends Error {}

/** Only for shared catalog metadata. Never cache account data or signed audio URLs. */
export function catalogCache<T>(load: (term: string) => Promise<T[]>, now = () => performance.now()) {
  const entries = new Map<string, { expires: number; rows: T[] }>();
  const pending = new Map<string, Promise<T[]>>();
  return async (term: string) => {
    const hit = entries.get(term);
    if (hit) {
      entries.delete(term);
      if (hit.expires > now()) {
        entries.set(term, hit);
        return { rows: hit.rows, status: 'hit' };
      }
    }
    const running = pending.get(term);
    if (running) return { rows: await running, status: 'joined' };
    // Bound tracked keys even if the database pool is saturated.
    if (pending.size >= 64) throw new CatalogBusy();
    const work = load(term);
    pending.set(term, work);
    try {
      const rows = await work;
      if (rows.length && Buffer.byteLength(JSON.stringify(rows)) <= 32_768) {
        if (entries.size >= 256) entries.delete(entries.keys().next().value!);
        entries.set(term, { rows, expires: now() + 30_000 });
      }
      return { rows, status: 'miss' };
    } finally {
      pending.delete(term);
    }
  };
}
