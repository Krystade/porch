// What a notification tap does, kept out of sw.ts so it is unit-tested. navigate() rejects for a window this worker
// doesn't control, so that case falls back to focus + a message the page acts on, and then to a new window.
export interface WinLike { url: string; focused?: boolean; navigate(url: string): Promise<WinLike | null>; focus(): Promise<unknown>; postMessage(m: unknown): void }
export interface ClientsLike {
  matchAll(o: { type: 'window'; includeUncontrolled: boolean }): Promise<readonly WinLike[]>;
  openWindow(url: string): Promise<unknown>;
}
export const OPEN_MSG = 'porch:open';

export async function openFromNotification(clients: ClientsLike, url: string, scope: string): Promise<'navigated' | 'messaged' | 'opened'> {
  const all = await clients.matchAll({ type: 'window', includeUncontrolled: true });
  const ours = all.filter((w) => w.url.startsWith(scope));
  const w = ours.find((x) => x.focused) ?? ours[0];
  if (w) {
    try {
      const n = await w.navigate(url);
      if (n) { await n.focus(); return 'navigated'; }
    } catch { /* not controlled by this worker */ }
    try { w.postMessage({ type: OPEN_MSG, url }); await w.focus(); return 'messaged'; } catch { /* fall through */ }
  }
  await clients.openWindow(url);
  return 'opened';
}
