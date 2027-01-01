// The PC can be on the home network twice, over two Wi-Fi cards. The video library offers Ring every card, and with a
// second one connected no picture ever came (Jan 1 2027: 5 of 5 calls empty, 13 of 13 fine before). Windows itself sends
// through one of them, so only that one is offered.
import dgram from 'node:dgram';
import { syncBuiltinESMExports } from 'node:module';
import os, { type NetworkInterfaceInfo } from 'node:os';

type Cards = NodeJS.Dict<NetworkInterfaceInfo[]>;
const net = (ip: string, mask: string) => ip.split('.').map((v, i) => +v & +mask.split('.')[i]).join('.');
/** `cards` without the others that are on the same network as the one with the address `used`. */
export function oneCard(cards: Cards, used: string | null): Cards {
  const of = (list: NetworkInterfaceInfo[] = []) => list.filter((a) => a.family === 'IPv4');
  const mine = Object.entries(cards).find(([, l]) => of(l).some((a) => a.address === used)), a = of(mine?.[1]).find((x) => x.address === used);
  if (!mine || !a) return cards;
  return Object.fromEntries(Object.entries(cards).filter(([name, l]) => name === mine[0] || !of(l).some((b) => net(b.address, a.netmask) === net(a.address, a.netmask))));
}
/** The address Windows sends from. Connecting a UDP socket sends nothing. */
export function usedAddress(to = '1.1.1.1'): Promise<string | null> {
  return new Promise((done) => {
    const s = dgram.createSocket('udp4'), end = (v: string | null) => { try { s.close(); } catch { /* closed */ } done(v); };
    s.once('error', () => end(null));
    s.connect(53, to, () => end(s.address().address));
  });
}
const real = os.networkInterfaces.bind(os);
let used: string | null = null;
/** Before each call: the cards may have changed since. */
export async function pickCard() { used = await usedAddress(); os.networkInterfaces = () => oneCard(real(), used); syncBuiltinESMExports(); return used; }
