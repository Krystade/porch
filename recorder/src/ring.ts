// Real Ring doorbells through ring-client-api (unofficial; talks to Ring's own servers like the Ring app does).
import { mkdirSync, readFileSync, writeFileSync, existsSync } from 'node:fs';
import { dirname } from 'node:path';
import { RingApi, PushNotificationAction, type RingCamera } from 'ring-client-api';
import type { CameraEvent, CameraSource } from './camera.ts';
import { ffmpegPath } from './ffmpeg.ts';

export class RingCameraSource implements CameraSource {
  constructor(private cam: RingCamera) {}
  get id() { return String(this.cam.id); }
  get name() { return this.cam.name; }
  onEvent(cb: (e: CameraEvent) => void) {
    this.cam.onNewNotification.subscribe((n) => {
      const cat = n.android_config?.category;
      const kind = cat === PushNotificationAction.Ding ? 'ring' : cat === PushNotificationAction.Motion ? 'motion' : null;
      if (!kind) return;
      const ding = n.data?.event?.ding;
      cb({ kind, at: Date.now(), ringId: ding?.id, snapshotUuid: n.img?.snapshot_uuid,
        person: ding?.detection_type === 'human' || ding?.subtype === 'human' });
    });
  }
  async snapshot(e?: CameraEvent) {
    try { return await this.cam.getSnapshot(e?.snapshotUuid ? { uuid: e.snapshotUuid } : undefined); }
    catch { return null; }   // battery cameras refuse snapshots while streaming or too often; the clip still records
  }
  record(file: string, seconds: number) { return this.cam.recordToFile(file, seconds); }
  async health() {
    const d = this.cam.data as { kind?: string; health?: { latest_signal_strength?: number } };
    return { model: this.cam.model, battery: this.cam.batteryLevel, wired: !this.cam.hasBattery,
      wifi: d.health?.latest_signal_strength ?? null };
  }
}

/** Reads the saved refresh token, keeps it current (Ring rotates it), returns every doorbell. */
export async function ringDoorbells(tokenFile: string): Promise<{ api: RingApi; cams: RingCameraSource[] }> {
  if (!existsSync(tokenFile)) throw new Error(`no Ring token at ${tokenFile}: run npm -w recorder run ring-login`);
  const refreshToken = readFileSync(tokenFile, 'utf8').trim();
  const api = new RingApi({ refreshToken, ffmpegPath: ffmpegPath(), cameraStatusPollingSeconds: 120, avoidSnapshotBatteryDrain: true,
    controlCenterDisplayName: 'Porch recorder' });
  api.onRefreshTokenUpdated.subscribe(({ newRefreshToken }) => {
    mkdirSync(dirname(tokenFile), { recursive: true });
    writeFileSync(tokenFile, newRefreshToken);
  });
  const cams = (await api.getCameras()).filter((c) => c.isDoorbot).map((c) => new RingCameraSource(c));
  return { api, cams };
}
