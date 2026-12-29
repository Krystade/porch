// Is Ring's push working for this account, and how fast? Uses its own sign-in (ring-login -- probe), so the live recorder
// is never touched. Writes to .secrets/push-probe.log: each push with how late it was, and how long a live stream takes
// to show its first picture.
//   npm -w recorder run push-probe             listen for pushes
//   npm -w recorder run push-probe -- stream   also open the doorbell's stream once and time it
import { RingApi } from 'ring-client-api';
import { paths } from './config.ts';
import { ffmpegPath } from './ffmpeg.ts';
import { fileLog, guardProcess, readSaved, writeAtomic } from './ops.ts';
import { pushSummary } from './push-summary.ts';
import { RingLink, findDoorbells, routeRingLogs, startPush } from './ring.ts';

const log = fileLog(paths.probeLog);
guardProcess(log);
await routeRingLogs(log);
const saved = readSaved(paths.probeToken);
if (!saved) { log('no probe token: run npm -w recorder run ring-login -- probe'); process.exit(1); }
const api = new RingApi({ refreshToken: saved.value, ffmpegPath: ffmpegPath(), cameraStatusPollingSeconds: 120, controlCenterDisplayName: 'Porch push test' });
api.onRefreshTokenUpdated.subscribe(({ newRefreshToken }) => { if (newRefreshToken) writeAtomic(paths.probeToken, newRefreshToken); });

const { raw, cams } = await findDoorbells(api, log, new RingLink(log));
const { devices } = await (api.restClient as any).request({ url: 'https://api.ring.com/device_info/v3/devices' });
for (const d of devices) log(`device ${d.id}: ${JSON.stringify({ kind: d.kind, owned: d.owned, operation_set: d.operation_set, subscribed: d.subscribed, subscribed_motions: d.subscribed_motions, alerts: d.alerts })}`);
if (!raw) { log('devices came from the owner endpoints; ring-client-api registers push itself'); }
else startPush(api, raw, log);
setTimeout(() => {
  const pr = (api as any).pushReceiver;
  pr?.onNotification?.(({ message }: any) => {
    log(`PUSH ${pushSummary(message?.data, Date.now())}`);
    log(`payload ${JSON.stringify(message?.data)}`);
  });
}, 0);

if (process.argv.includes('stream')) {
  const t = Date.now();
  const call: any = await cams[0].liveCall();
  log(`stream: call open after ${Date.now() - t} ms`);
  let first = true, seen = false;
  call.onVideoRtp.subscribe((p: any) => {
    const b: Buffer = p.payload, type = b[0] & 31, nal = type === 28 ? b[1] & 31 : type;
    if (first) { first = false; log(`stream: first video packet after ${Date.now() - t} ms`); call.requestKeyFrame(); }
    if (!seen && nal === 5) { seen = true; log(`stream: first full picture after ${Date.now() - t} ms`); call.stop(); }
  });
  setTimeout(() => call.stop(), 25_000);
}
