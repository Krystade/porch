// A camera that makes synthetic test footage with ffmpeg (testsrc + a tone). Used by tests and `npm run fake`.
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { CameraEvent, CameraHealth, CameraSource } from './camera.ts';
import { runFfmpeg } from './ffmpeg.ts';

export class FakeCamera implements CameraSource {
  private cbs: ((e: CameraEvent) => void)[] = [];
  recordings = 0;
  failRecord = false;
  constructor(public id = 'fake-1', public name = 'Front Door', private healthData: CameraHealth = { model: 'Fake Doorbell', battery: 82, wifi: -52, wired: false }) {}
  onEvent(cb: (e: CameraEvent) => void) { this.cbs.push(cb); }
  emit(e: Partial<CameraEvent> & { kind: CameraEvent['kind'] }) { const ev = { at: Date.now(), ...e }; this.cbs.forEach((cb) => cb(ev)); }
  async snapshot(): Promise<Buffer> {
    const dir = mkdtempSync(join(tmpdir(), 'porch-snap-'));
    try {
      const f = join(dir, 's.jpg');
      await runFfmpeg(['-f', 'lavfi', '-i', 'testsrc=size=640x360:rate=1', '-frames:v', '1', f]);
      return readFileSync(f);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  }
  async record(file: string, seconds: number): Promise<void> {
    this.recordings++;
    if (this.failRecord) throw new Error('fake: stream did not start');
    await runFfmpeg(['-f', 'lavfi', '-i', `testsrc=size=640x360:rate=15:duration=${seconds}`, '-f', 'lavfi', '-i', `sine=frequency=440:duration=${seconds}`,
      '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-shortest', file]);
  }
  async health() { return this.healthData; }
}
