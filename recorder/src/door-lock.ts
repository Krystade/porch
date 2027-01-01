// The one step between "that's a resident" and the real lock. Off unless the switch file says on (door-unlock -- on|off),
// and the switch is read again at the moment of unlocking.
import { type LockLine, relock } from './smartrent.ts';

type Line = Pick<LockLine, 'set' | 'close'>;
export interface DoorLockDeps {
  enabled: () => boolean;
  /** Someone may come in by face alone right now. */
  timed?: () => boolean;
  connect: () => Promise<Line>;
  /** Whether SmartRent has the door locked right now; null when unknown. */
  locked: () => Promise<boolean | null>;
  /** Tells the phones. Returns how many it reached. */
  alert: (title: string, body: string) => Promise<number>;
  log: (m: string) => void;
  /** What is known about the lock after each command; null when it didn't say. `who` when it was unlocked. */
  state?: (locked: boolean | null, who?: string) => void;
  /** True as soon as this unlocked the door, false once it's locked or a phone was told it isn't. Kept on disk, so a
   * crash at any point in between is picked up at the next start. */
  owed?: (yes: boolean) => void;
  /** How long after unlocking a door that's still unlocked is worth an alert. */
  remindMs?: number;
  /** How long until an alert about a door that isn't surely locked is tried again after reaching nobody. */
  againMs?: number;
}
export class DoorLock {
  private ready: Promise<Line | null> | null = null;
  private working = 0;
  /** A command is on its way to the lock. */
  get busy() { return this.working > 0; }
  constructor(private d: DoorLockDeps) {}
  private reminder: NodeJS.Timeout | undefined;
  private known(locked: boolean | null, who?: string) { if (locked) { clearTimeout(this.reminder); this.d.owed?.(false); } this.d.state?.(locked, who); }

  /** Connects ahead of time, so a match doesn't wait for it. */
  prepare() {
    if (this.ready || !(this.d.enabled() || this.d.timed?.())) return;
    this.ready = this.d.connect().catch((e) => { this.d.log(`lock connection failed: ${(e as Error).message}`); return null; });
  }
  /** Lets an unused connection go. */
  release() { const r = this.ready; this.ready = null; void r?.then((l) => l?.close()); }

  /** Unlocks for one resident (`phone`), for the button in Porch, or during an access time (`time`). Only `phone` needs the switch. 'opened': the lock itself went from locked to unlocked. 'already': it was unlocked before.
   * Null when switched off or when nothing shows the door unlocked. */
  async unlock(name: string, how: 'phone' | 'button' | 'time' = 'phone'): Promise<'opened' | 'already' | null> {
    this.working++;
    try { return await this.open(name, how); } finally { this.working--; }
  }
  private async open(name: string, how: 'phone' | 'button' | 'time'): Promise<'opened' | 'already' | null> {
    const button = how === 'button', allowed = () => button || (how === 'time' ? !!this.d.timed?.() : this.d.enabled());
    if (!allowed()) { this.release(); return null; }
    const { log } = this.d, t = Date.now(), ready = this.ready;
    this.ready = null;
    let line = await ready, sent = false, ok = false;
    try {
      // set() throws only before anything is sent, so trying again can't unlock twice.
      for (let i = 0; i < 2 && !sent; i++) {
        try {
          line ??= await this.d.connect();
          if (!allowed()) { log('switched off: not unlocking'); return null; }
          const done = line.set(false); sent = true;
          ok = await done;
        } catch (e) { sent = false; log(`unlock not sent: ${(e as Error).message}`); line?.close(); line = null; }
      }
    } finally { line?.close(); }
    const opened = ok;
    if (opened) this.d.owed?.(true);
    // No word from the lock: it may have been unlocked already.
    if (!ok && sent) ok = (await this.d.locked().catch(() => null)) === false;
    log(ok ? `UNLOCKED for ${name}, ${((Date.now() - t) / 1000).toFixed(1)} s after ${button ? 'the button' : 'the match'}` : sent ? 'unlock sent, not confirmed' : 'could not unlock');
    this.known(ok ? false : sent ? null : await this.d.locked().catch(() => null), ok ? name : undefined);
    await this.tell(ok ? 'Front door unlocked' : sent ? 'Front door may be unlocked' : "Couldn't unlock the front door",
      ok ? (button ? 'With the button in Porch.' : how === 'time' ? `For ${name}: face matched during an access time.` : `For ${name}: face and phone matched.`)
        : sent ? `The lock didn't confirm it opened${button ? '' : ` for ${name}`}. Check that it's locked.` : button ? "The lock isn't answering. Use the code." : `${name} is at the door. Use the code.`, sent && !ok);
    if (sent) { clearTimeout(this.reminder); this.reminder = setTimeout(() => void this.remind(), this.d.remindMs ?? 5 * 60_000); this.reminder.unref?.(); }
    return opened ? 'opened' : ok ? 'already' : null;
  }
  /** Locks the door again, unless someone already has. With the button in Porch only a failure is worth an alert. */
  async lockAgain(button = false): Promise<boolean> {
    this.working++;
    try { return await this.shut(button); } finally { this.working--; }
  }
  private async shut(button: boolean): Promise<boolean> {
    if (await this.d.locked().catch(() => null) === true) { this.d.log('already locked by hand'); this.known(true); return true; }
    const t = Date.now();
    const ok = await relock(this.d.connect, this.d.log) || await this.d.locked().catch(() => null) === true;
    this.d.log(ok ? `LOCKED AGAIN, ${((Date.now() - t) / 1000).toFixed(1)} s after deciding to` : 'COULD NOT LOCK');
    this.known(ok ? true : null);
    if (!ok || !button) await this.tell(ok ? 'Front door locked again' : "Couldn't lock the front door", ok ? 'Nobody in view for 15 seconds.' : 'Lock it by hand.', !ok);
    return ok;
  }
  /** The camera never showed a shut door with nobody there, or can't be asked. */
  async notLocking(why = 'the door looked open, or someone was there') {
    if (await this.d.locked().catch(() => null) === true) { this.known(true); return; }
    this.d.log(`not locking: ${why}`);
    await this.tell('Front door is still unlocked', `It didn't lock itself: ${why}.`, true);
  }
  private async remind() {
    const locked = await this.d.locked().catch(() => null);
    if (locked === true) return;
    this.d.log(`5 min later: ${locked === false ? 'still unlocked' : 'lock state unknown'}`);
    await this.tell(locked === false ? 'Front door still unlocked' : 'Is the front door locked?', locked === false ? 'It was unlocked and never locked again.' : "SmartRent isn't answering, so check the door.", true);
  }
  /** `must`: the door may be unlocked, so with no internet it's tried again, for up to half an hour or until it's locked. */
  private async tell(title: string, body: string, must = false, left = 30) {
    const n = await this.d.alert(title, body).catch((e) => { this.d.log(`alert failed: ${(e as Error).message}`); return 0; });
    this.d.log(`alert "${title}": ${n} phone(s)`);
    if (must && n) this.d.owed?.(false);
    if (must && !n && left > 0) setTimeout(async () => {
      if (await this.d.locked().catch(() => null) !== true) await this.tell(title, body, true, left - 1); else this.known(true);
    }, this.d.againMs ?? 60_000).unref?.();
  }
}
