// URL switches that exist for tests only. Production builds ignore them, so a crafted link can't change behaviour.
export const STILL_DEFAULT_MS = 5 * 60_000;

/** "Still watching?" delay: `?still=<ms>` in dev builds (a positive number), otherwise 5 minutes. */
export function stillMs(dev: boolean, search: string): number {
  if (!dev) return STILL_DEFAULT_MS;
  const n = Number(new URLSearchParams(search).get('still'));
  return Number.isFinite(n) && n > 0 ? n : STILL_DEFAULT_MS;
}
