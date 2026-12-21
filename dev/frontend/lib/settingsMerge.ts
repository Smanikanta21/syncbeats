/** A stale browser snapshot must not override current cloud preferences. */
export function mergeAccountSettings<T extends object>(defaults: T, local: Partial<T>, cloud: Partial<T>): T {
  const merged = { ...defaults, ...local, ...cloud };
  const values = merged as Record<string, unknown>;
  const base = defaults as Record<string, unknown>;
  const cached = local as Record<string, unknown>;
  const remote = cloud as Record<string, unknown>;
  for (const key of ['islandCustomizer', 'gradientSettings', 'ambientColors', 'ambientPositions']) {
    values[key] = { ...(base[key] as object), ...(cached[key] as object), ...(remote[key] as object) };
  }
  return merged;
}
