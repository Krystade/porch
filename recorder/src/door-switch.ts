// The door unlock's switch and saved SmartRent sign-in, both in recorder/.secrets (gitignored).
import { existsSync, readFileSync, rmSync } from 'node:fs';
import { paths } from './config.ts';
import { readSaved, writeAtomic } from './ops.ts';
import { type Session, refresh } from './smartrent.ts';

export interface Door { on: boolean; lockId?: number }
/** Anything unreadable counts as off. The lock stays known while off: the button in Porch works either way. */
export function doorSwitch(file = paths.doorSwitch): Door {
  try { const d = JSON.parse(readFileSync(file, 'utf8')); return Number.isInteger(d?.lockId) ? { on: d.on === true, lockId: d.lockId } : { on: false }; } catch { return { on: false }; }
}
export const setSwitch = (d: Door, file = paths.doorSwitch) => writeAtomic(file, JSON.stringify(d));
export const saveSession = (s: Session, file = paths.smartrent) => writeAtomic(file, JSON.stringify(s));
export function forgetSession(file = paths.smartrent) { for (const f of [file, `${file}.bak`]) rmSync(f, { force: true }); }

let busy: Promise<string> | null = null;
/** A working access token, renewed when it's about to run out (or `fresh`). One renewal at a time: each may replace the last. */
export function accessToken(fresh = false, file = paths.smartrent, renew = refresh): Promise<string> {
  return busy ??= (async () => {
    const saved = readSaved(file);
    if (!saved) throw new Error('not signed in to SmartRent');
    const s: Session = JSON.parse(saved.value);
    if (!fresh && s.expires * 1000 > Date.now() + 60_000) return s.access;
    const next = await renew(s.refresh);
    if (existsSync(file)) saveSession(next, file);   // switched off meanwhile: don't bring the sign-in back
    return next.access;
  })().finally(() => { busy = null; });
}
