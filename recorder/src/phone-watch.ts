// Notices when one phone joins the home Wi-Fi. Every other device on the network is ignored.
import { spawn } from 'node:child_process';
import dgram from 'node:dgram';
import { createInterface } from 'node:readline';
import type { Log } from './ops.ts';
import { ArrivalTracker, parseDhcpRequest } from './phone-arrival.ts';

export const AWAY_MS = 2 * 60_000;
const macKey = (m: string) => m.replace(/[^0-9a-f]/gi, '').toLowerCase();

/** Every device that asks to join the Wi-Fi. Used to find a resident's phone (phone-guess); kept on this PC only. */
export function watchJoins(onJoin: (mac: string, ip: string | null) => void, log: Log) {
  const s = dgram.createSocket({ type: 'udp4', reuseAddr: true });
  s.on('error', (e) => log(`port 67: ${e.message}`));
  s.on('message', (m) => { const r = parseDhcpRequest(m); if (r) onJoin(r.mac, r.ip); });
  s.bind(67);
}

export function watchPhone(phone: { ip: string; mac: string }, log: Log, onArrive: (at: number, how: string) => void) {
  let ip = phone.ip, ping: ReturnType<typeof spawn> | null = null, stopped = false, quiet = false, heardOnce = false;
  const mac = macKey(phone.mac), tracker = new ArrivalTracker(AWAY_MS);
  const heard = (how: string) => {
    const now = Date.now(), gone = tracker.silentFor(now) ?? 0, arrived = tracker.heard(now, how === 'join request');
    if (!heardOnce) { heardOnce = true; log(`phone is here (${how})`); }
    if (arrived) { log(`ARRIVED via ${how}, after ${Math.round(arrived.awayMs / 1000)} s away`); onArrive(now, how); }
    else if (quiet) log(`back via ${how}${gone >= AWAY_MS ? `, after ${Math.round(gone / 1000)} s of silence (not an arrival: it never rejoined)` : ''}`);
    quiet = false;
  };
  const startPing = () => {
    if (stopped) return;
    const p = ping = spawn('ping', ['-t', '-w', '900', ip], { windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] });
    // "Destination host unreachable" is this PC talking, not the phone: only a real reply has a TTL.
    createInterface({ input: p.stdout! }).on('line', (l) => { if (l.includes('TTL=')) heard('ping'); });
    p.on('error', (e) => log(`ping failed: ${e.message}`));
    p.on('close', () => setTimeout(startPing, 1000));
  };
  startPing();
  const listen = (port: number, onMessage: (m: Buffer, from: string) => void, group?: string) => {
    const s = dgram.createSocket({ type: 'udp4', reuseAddr: true });
    s.on('error', (e) => log(`port ${port}: ${e.message}`));
    s.on('message', (m, r) => onMessage(m, r.address));
    s.bind(port, () => { if (group) s.addMembership(group); });
    return s;
  };
  const sockets = [
    listen(67, (m) => {
      const r = parseDhcpRequest(m);
      if (r?.mac !== mac) return;
      if (r.ip && r.ip !== ip) { ip = r.ip; log('the phone asked for a new address; following it'); ping?.kill(); }
      heard('join request');
    }),
    listen(5353, (_m, from) => { if (from === ip) heard('announcement'); }, '224.0.0.251'),
  ];
  const timer = setInterval(() => {
    const s = tracker.silentFor(Date.now());
    if (!quiet && s != null && s > 15_000) { quiet = true; log('quiet for 15 s'); }
  }, 1000);
  const stop = () => { stopped = true; ping?.kill(); clearInterval(timer); sockets.forEach((s) => s.close()); };
  process.on('exit', () => ping?.kill());
  return { stop, /** Gone long enough that its next contact is an arrival. */ away: () => (tracker.silentFor(Date.now()) ?? 0) >= AWAY_MS };
}
