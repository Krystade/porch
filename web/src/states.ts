// Pure UI decisions (no Firebase imports) so they are unit-tested: what to say when loading, offline, failed or empty.

/** Member gate. Offline, Firestore answers from cache: a missing doc there means "don't know", not "not a member". */
export type Gate = 'member' | 'unknown' | 'denied';
export function memberGate(s: { exists: boolean; fromCache: boolean } | { error: string }): Gate {
  if ('error' in s) return s.error === 'permission-denied' ? 'denied' : 'unknown';
  if (s.exists) return 'member';
  return s.fromCache ? 'unknown' : 'denied';
}

/** Login error by Firebase code. Only a real credential rejection says the code is wrong. */
export function loginMessage(code: string | undefined, online = true): string {
  if (!online || code === 'auth/network-request-failed') return 'No connection. Check Wi-Fi or cellular and try again.';
  if (code === 'auth/too-many-requests') return 'Too many tries. Wait a few minutes, then try again.';
  if (code === 'auth/invalid-credential' || code === 'auth/wrong-password' || code === 'auth/invalid-login-credentials'
    || code === 'auth/user-not-found' || code === 'auth/invalid-password') return "That code isn't right.";
  return `Couldn't sign in${code ? ` (${code.replace(/^auth\//, '')})` : ''}. Try again.`;
}

/** Activity / Search list state. An error or a cache-only empty answer is never shown as "nobody came".
 * `offline` is the graced check (useOffline): Firestore first answers from the phone's copy even when online (a day
 * loaded once before reads as empty for a moment), so an empty cached answer is still loading until that says offline. */
export type ListState = 'loading' | 'error' | 'offline-empty' | 'empty' | 'list';
export function listState(items: unknown[] | null, error: string | null, fromCache: boolean, offline: boolean): ListState {
  if (error && !items) return 'error';
  if (!items) return 'loading';
  if (items.length) return 'list';
  if (fromCache) return offline ? 'offline-empty' : 'loading';
  return 'empty';
}

/** The alerts card on Activity. Off or dropped: shown until this phone is subscribed. In a Safari tab, or with
 * notifications refused, there is nothing to tap here, so it can be put away ("Not now") for 30 days or until that changes. */
export type CardKind = 'install' | 'denied' | 'off' | 'gone';
export interface CardHidden { state: string; at: number }
export const CARD_SNOOZE_MS = 30 * 86_400_000;
export function alertsCard(a: { state: string; optOut?: boolean } | null, hidden: CardHidden | null, now: number): CardKind | null {
  if (!a || a.optOut) return null;
  if (a.state === 'off' || a.state === 'gone') return a.state;
  if (a.state === 'install' || a.state === 'denied') return hidden?.state === a.state && now - hidden.at < CARD_SNOOZE_MS ? null : a.state;
  return null;
}

/** After the clock moves from `prevToday` to `today`, a view sitting on today follows it to the new day. */
export const followToday = (day: number, prevToday: number, today: number) => (day === prevToday ? today : day);

export const phonesLabel = (n: number | null) =>
  n == null ? '' : n === 0 ? 'No phones get alerts yet.' : n === 1 ? '1 phone gets alerts.' : `${n} phones get alerts.`;
