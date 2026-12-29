// Does a phone join the home Wi-Fi early enough to start the doorbell's video before its owner reaches the door?
// Watches one phone and ignores every other device. Touches neither Ring nor the lock.
//   npm -w recorder run phone-probe -- <phone ip> <phone mac>    log arrivals to .secrets/phone-probe.log
//   npm -w recorder run phone-probe -- report                    each arrival against the doorbell's visits
import { spawn } from 'node:child_process';
import dgram from 'node:dgram';
import { existsSync, readFileSync } from 'node:fs';
import { isIPv4 } from 'node:net';
import { createInterface } from 'node:readline';
import { paths } from './config.ts';
import { fileLog, guardProcess } from './ops.ts';
import { ArrivalTracker, leadSeconds, parseDhcpRequest, visitStarts } from './phone-arrival.ts';

const AWAY_MS = 2 * 60_000;
const [first, second] = process.argv.slice(2);
if (first === 'report') {
  const read = (f: string) => (existsSync(f) ? readFileSync(f, 'utf8') : '');
  const visits = visitStarts(read(paths.log));
  const arrivals = [...read(paths.phoneLog).matchAll(/^(\S+) ARRIVED (.*)$/gm)];
  for (const [, at, how] of arrivals) {
    const lead = leadSeconds(Date.parse(at), visits);
    console.log(`${new Date(at).toLocaleString()}  ${how}  ${lead == null ? 'no visit within 5 min' : lead >= 0 ? `${lead.toFixed(1)} s BEFORE the doorbell's motion` : `${(-lead).toFixed(1)} s AFTER the doorbell's motion`}`);
  }
  if (!arrivals.length) console.log('no arrivals yet');
  process.exit(0);
}
const mac = (second ?? '').replace(/[^0-9a-f]/gi, '').toLowerCase();
if (!isIPv4(first ?? '') || mac.length !== 12) { console.error('usage: phone-probe -- <phone ip> <phone mac> | report'); process.exit(1); }

const log = fileLog(paths.phoneLog);
guardProcess(log);
let ip = first;
const tracker = new ArrivalTracker(AWAY_MS);
let quiet = false, heardOnce = false;
function heard(how: string) {
  const now = Date.now();
  const arrived = tracker.heard(now);
  if (!heardOnce) { heardOnce = true; log(`phone is here (${how})`); }
  if (arrived) log(`ARRIVED via ${how}, after ${Math.round(arrived.awayMs / 1000)} s away`);
  else if (quiet) log(`back via ${how}`);
  quiet = false;
}

let ping: ReturnType<typeof spawn> | null = null;
function startPing() {
  const target = ip;
  const p = ping = spawn('ping', ['-t', '-w', '900', target], { windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] });
  // "Destination host unreachable" is this PC talking, not the phone: only a real reply has a TTL.
  createInterface({ input: p.stdout! }).on('line', (l) => { if (l.includes('TTL=')) heard('ping'); });
  p.on('error', (e) => log(`ping failed: ${e.message}`));
  p.on('close', () => setTimeout(startPing, 1000));
}
startPing();
process.on('exit', () => ping?.kill());

function listen(port: number, onMessage: (m: Buffer, from: string) => void, group?: string) {
  const s = dgram.createSocket({ type: 'udp4', reuseAddr: true });
  s.on('error', (e) => log(`port ${port}: ${e.message}`));
  s.on('message', (m, r) => onMessage(m, r.address));
  s.bind(port, () => { if (group) s.addMembership(group); log(`listening on ${port}`); });
}
listen(67, (m) => {
  const r = parseDhcpRequest(m);
  if (r?.mac !== mac) return;
  if (r.ip && r.ip !== ip) { ip = r.ip; log('the phone asked for a new address; following it'); ping?.kill(); }
  heard('join request');
});
listen(5353, (_m, from) => { if (from === ip) heard('announcement'); }, '224.0.0.251');

setInterval(() => {
  const s = tracker.silentFor(Date.now());
  if (!quiet && s != null && s > 15_000) { quiet = true; log('quiet for 15 s'); }
}, 1000);
