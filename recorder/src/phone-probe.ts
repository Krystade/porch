// Does a phone join the home Wi-Fi early enough to start the doorbell's video before its owner reaches the door?
// Watches one phone and ignores every other device. Touches neither Ring nor the lock.
//   npm -w recorder run phone-probe -- <phone ip> <phone mac>    log arrivals to .secrets/phone-probe.log
//   npm -w recorder run phone-probe -- report                    each arrival against the doorbell's visits
import { existsSync, readFileSync } from 'node:fs';
import { isIPv4 } from 'node:net';
import { paths } from './config.ts';
import { fileLog, guardProcess } from './ops.ts';
import { leadSeconds, visitStarts } from './phone-arrival.ts';
import { watchPhone } from './phone-watch.ts';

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
if (!isIPv4(first ?? '') || (second ?? '').replace(/[^0-9a-f]/gi, '').length !== 12) { console.error('usage: phone-probe -- <phone ip> <phone mac> | report'); process.exit(1); }
const log = fileLog(paths.phoneLog);
guardProcess(log);
watchPhone({ ip: first, mac: second }, log, () => {});
