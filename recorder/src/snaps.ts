// Snapshot capture (Ring Pro parity): one still per camera per hour, kept 14 days, so you can see the door between visits.
// Ring's own hourly snapshots aren't readable by a shared user, so the PC asks for one. A forced snapshot briefly wakes a
// battery doorbell, which is why it's hourly (Ring's own default for battery devices), not every few minutes.
import type { Store } from './store.ts';
import type { CameraSource } from './camera.ts';

export const SNAP_KEEP_DAYS = 14;
const pad = (n: number) => String(n).padStart(2, '0');
export const snapId = (camId: string, at: number) => {
  const d = new Date(at);
  return `${d.getUTCFullYear()}${pad(d.getUTCMonth() + 1)}${pad(d.getUTCDate())}-${pad(d.getUTCHours())}${pad(d.getUTCMinutes())}-${camId}`;
};

export async function captureSnaps(store: Store, cams: CameraSource[], log: (m: string) => void, now = Date.now()) {
  for (const cam of cams) {
    const jpg = await cam.snapshot().catch(() => null);
    if (!jpg?.length) { log(`snapshot ${cam.name}: none (doorbell busy or asleep)`); continue; }
    const id = snapId(cam.id, now);
    const path = await store.upload(`snaps/${id}.jpg`, jpg, 'image/jpeg');
    await store.db.doc(`snaps/${id}`).set({ at: now, cameraId: cam.id, camera: cam.name, path, bytes: jpg.length });
  }
  const old = await store.db.collection('snaps').where('at', '<', now - SNAP_KEEP_DAYS * 86_400_000).get();
  for (const d of old.docs) {
    await store.bucket().file(d.get('path')).delete().catch(() => {});
    await d.ref.delete();
  }
  if (old.size) log(`snapshots: removed ${old.size} older than ${SNAP_KEEP_DAYS} days`);
}

/** Runs at the top of every hour. */
export function scheduleSnaps(store: Store, cams: CameraSource[], log: (m: string) => void) {
  const tick = () => captureSnaps(store, cams, log).catch((e) => log(`snapshots failed: ${(e as Error).message}`));
  const next = () => 3600_000 - (Date.now() % 3600_000) + 5_000;
  const loop = () => setTimeout(() => { tick(); loop(); }, next());
  loop();
}
