/** Talk button: a tap turns talking on or off; holding it talks only while held (walkie-talkie). */
export const HOLD_MS = 400;
export function afterPress(wasTalking: boolean, heldMs: number): 'on' | 'off' {
  if (wasTalking) return 'off';
  return heldMs >= HOLD_MS ? 'off' : 'on';
}


/** Event ids start with the UTC time of the visit: 20261221-103602-... */
export function eventAt(id: string): number | null {
  const m = id.match(/^(\d{4})(\d{2})(\d{2})-(\d{2})(\d{2})(\d{2})/);
  return m ? Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +m[6]) : null;
}
/** "0:42", "3:05", "1:02:10" since the ring. */
export function ringAgo(at: number, now: number): string {
  const s = Math.max(0, Math.floor((now - at) / 1000));
  const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), ss = String(s % 60).padStart(2, '0');
  return h ? `${h}:${String(m).padStart(2, '0')}:${ss}` : `${m}:${ss}`;
}
/** An alert opened within this long of the ring dials the doorbell by itself; later, the visitor has likely left. */
export const ALERT_DIAL_MS = 3 * 60_000;
export function alertDials(eventId: string | null, now: number): boolean {
  const at = eventId ? eventAt(eventId) : null;
  return at == null || now - at < ALERT_DIAL_MS;
}
