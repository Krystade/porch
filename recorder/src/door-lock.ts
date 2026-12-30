// The one step between "that's a resident" and the real lock. Off unless the switch file says on (door-unlock -- on|off),
// and the switch is read again at the moment of unlocking.
import { type LockLine, relock } from './smartrent.ts';

type Line = Pick<LockLine, 'set' | 'close'>;
export interface DoorLockDeps {
  enabled: () => boolean;
  connect: () => Promise<Line>;
  /** Whether SmartRent has the door locked right now; null when unknown. */
  locked: () => Promise<boolean | null>;
  /** Tells the phones. Returns how many it reached. */
  alert: (title: string, body: string) => Promise<number>;
  log: (m: string) => void;
  /** How long after unlocking a door that's still unlocked is worth an alert. */
  remindMs?: number;
}
export class DoorLock {
  private ready: Promise<Line | null> | null = null;
  constructor(private d: DoorLockDeps) {}

  /** Connects ahead of time, so a match doesn't wait for it. */
  prepare() {
    if (this.ready || !this.d.enabled()) return;
    this.ready = this.d.connect().catch((e) => { this.d.log(`lock connection failed: ${(e as Error).message}`); return null; });
  }
  /** Lets an unused connection go. */
  release() { const r = this.ready; this.ready = null; void r?.then((l) => l?.close()); }

  /** Unlocks for one resident. 'opened': the lock itself went from locked to unlocked. 'already': it was unlocked before.
   * Null when switched off or when nothing shows the door unlocked. */
  async unlock(name: string): Promise<'opened' | 'already' | null> {
    if (!this.d.enabled()) { this.release(); return null; }
    const { log } = this.d, t = Date.now();
    let line = await this.ready, sent = false, ok = false;
    this.ready = null;
    try {
      // set() throws only before anything is sent, so trying again can't unlock twice.
      for (let i = 0; i < 2 && !sent; i++) {
        try {
          line ??= await this.d.connect();
          if (!this.d.enabled()) { log('switched off: not unlocking'); return null; }
          const done = line.set(false); sent = true;
          ok = await done;
        } catch (e) { sent = false; log(`unlock not sent: ${(e as Error).message}`); line?.close(); line = null; }
      }
    } finally { line?.close(); }
    const opened = ok;
    // No word from the lock: it may have been unlocked already.
    if (!ok && sent) ok = (await this.d.locked().catch(() => null)) === false;
    log(ok ? `UNLOCKED for ${name}, ${((Date.now() - t) / 1000).toFixed(1)} s after the match` : sent ? 'unlock sent, not confirmed' : 'could not unlock');
    await this.tell(ok ? 'Front door unlocked' : sent ? 'Front door may be unlocked' : "Couldn't unlock the front door",
      ok ? `For ${name}: face and phone matched.` : sent ? `The lock didn't confirm it opened for ${name}. Check that it's locked.` : `${name} is at the door. Use the code.`);
    if (sent) setTimeout(() => void this.remind(), this.d.remindMs ?? 5 * 60_000).unref?.();
    return opened ? 'opened' : ok ? 'already' : null;
  }
  /** Locks the door again, unless someone already has. */
  async lockAgain(): Promise<boolean> {
    if (await this.d.locked().catch(() => null) === true) { this.d.log('already locked by hand'); return true; }
    const t = Date.now();
    const ok = await relock(this.d.connect, this.d.log) || await this.d.locked().catch(() => null) === true;
    this.d.log(ok ? `LOCKED AGAIN, ${((Date.now() - t) / 1000).toFixed(1)} s after deciding to` : 'COULD NOT LOCK');
    await this.tell(ok ? 'Front door locked again' : "Couldn't lock the front door", ok ? 'Nobody in view for 15 seconds.' : 'Lock it by hand.');
    return ok;
  }
  /** The camera never showed a shut door with nobody there. */
  async notLocking() {
    if (await this.d.locked().catch(() => null) === true) return;
    this.d.log('never saw a shut door with nobody there: not locking');
    await this.tell('Front door is still unlocked', "It didn't lock itself: the door looked open, or someone was there.");
  }
  private async remind() {
    const locked = await this.d.locked().catch(() => null);
    if (locked === true) return;
    this.d.log(`5 min later: ${locked === false ? 'still unlocked' : 'lock state unknown'}`);
    await this.tell(locked === false ? 'Front door still unlocked' : 'Is the front door locked?', locked === false ? 'It was unlocked for an arrival and never locked again.' : "SmartRent isn't answering, so check the door.");
  }
  private async tell(title: string, body: string) {
    const n = await this.d.alert(title, body).catch((e) => { this.d.log(`alert failed: ${(e as Error).message}`); return 0; });
    this.d.log(`alert "${title}": ${n} phone(s)`);
  }
}
