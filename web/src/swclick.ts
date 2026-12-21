// What a notification tap does, kept out of sw.ts so it is unit-tested. navigate() rejects for a window this worker
// doesn't control, so controlled windows go first, and an uncontrolled one gets focus + a message the page acts on;
// only with no Porch window (or one that can't be told) does it open a new one.
export interface WinLike { url: string; focused?: boolean; navigate(url: string): Promise<WinLike | null>; focus(): Promise<unknown>; postMessage(m: unknown): void }
export interface ClientsLike {
  matchAll(o: { type: 'window'; includeUncontrolled: boolean }): Promise<readonly WinLike[]>;
  openWindow(url: string): Promise<unknown>;
}
export const OPEN_MSG = 'porch:open';

export async function openFromNotification(clients: ClientsLike, url: string, scope: string): Promise<'navigated' | 'messaged' | 'opened'> {
  // A window this worker controls first (navigate works there), then any Porch window.
  const pick = async (includeUncontrolled: boolean) => {
    const ours = (await clients.matchAll({ type: 'window', includeUncontrolled })).filter((w) => w.url.startsWith(scope));
    return ours.find((x) => x.focused) ?? ours[0];
  };
  const w = (await pick(false)) ?? (await pick(true));
  if (w) {
    let n: WinLike | null = null;
    try { n = await w.navigate(url); } catch { /* not controlled by this worker */ }
    // Once it has navigated (or has the message), a focus that fails must not open a second window.
    if (n) { try { await n.focus(); } catch { /* already showing */ } return 'navigated'; }
    let told = false;
    try { w.postMessage({ type: OPEN_MSG, url }); told = true; } catch { /* fall through */ }
    if (told) { try { await w.focus(); } catch { /* already showing */ } return 'messaged'; }
  }
  await clients.openWindow(url);
  return 'opened';
}
