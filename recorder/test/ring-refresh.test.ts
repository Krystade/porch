import { expect, test } from 'vitest';
import { RingCameraSource } from '../src/ring.ts';

test('a doorbell that goes offline, or comes back, is noticed while running', async () => {
  const data: any = { id: 7, description: 'Front Door', settings: { keep: 1 }, alerts: { connection: 'offline' } };
  const cam: any = { id: 7, name: 'Front Door', model: 'x', data, get isOffline() { return this.data.alerts.connection === 'offline'; }, updateData(d: any) { this.data = d; } };
  const src = new RingCameraSource(cam);
  let connection = 'online', down = false;
  src.rest = { request: async () => { if (down) throw new Error('no answer'); return { devices: [{ id: 8, alerts: { connection: 'offline' } }, { id: 7, settings: {}, alerts: { connection }, health: { battery_present: true, battery_percentage: 85, rssi: -70 } }] }; } } as any;
  expect(src.offline).toBe(true);
  expect(await src.health()).toMatchObject({ offline: false, battery: 85, wifi: -70 });
  expect(src.offline).toBe(false);
  expect(cam.data).toMatchObject({ description: 'Front Door', settings: { keep: 1 } });
  connection = 'offline';
  await src.refresh();
  expect(src.offline).toBe(true);
  connection = 'online'; down = true;
  await expect(src.refresh()).rejects.toThrow();
  expect(src.offline).toBe(true);
});
