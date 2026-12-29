/** Turns "heard from the phone" moments into arrivals: the first one after a long enough silence. A sleeping iPhone
 * skips a ping now and then, so a short gap is not a departure. */
export class ArrivalTracker {
  private last: number | null = null;
  constructor(private awayMs: number) {}
  /** Null unless this is an arrival. The first time ever is not one: the phone may have been home all along. */
  heard(at: number): { awayMs: number } | null {
    const gap = this.last == null ? 0 : at - this.last;
    this.last = Math.max(at, this.last ?? at);
    return gap >= this.awayMs ? { awayMs: gap } : null;
  }
  silentFor(at: number) { return this.last == null ? null : at - this.last; }
}

/** The sender and the address it asks for, from a phone's DHCP request (broadcast when it joins Wi-Fi). */
export function parseDhcpRequest(b: Buffer): { mac: string; ip: string | null } | null {
  if (b.length < 240 || b[0] !== 1 || b[2] !== 6 || b.readUInt32BE(236) !== 0x63825363) return null;
  const mac = b.subarray(28, 34).toString('hex');
  let ip: string | null = null;
  for (let i = 240; i < b.length && b[i] !== 255;) {
    if (b[i] === 0) { i++; continue; }
    const len = b[i + 1];
    if (len === undefined || i + 2 + len > b.length) break;
    if (b[i] === 50 && len === 4) ip = [...b.subarray(i + 2, i + 6)].join('.');
    i += 2 + len;
  }
  return { mac, ip };
}

/** Visits in recorder.log, by when Ring says the motion started (the time in the event id). */
export function visitStarts(log: string): number[] {
  return [...log.matchAll(/event (\d{4})(\d\d)(\d\d)-(\d\d)(\d\d)(\d\d)(\d{3})-\S+ via /g)]
    .map(([, y, mo, d, h, mi, s, ms]) => Date.UTC(+y, +mo - 1, +d, +h, +mi, +s, +ms));
}

/** How long before (+) or after (-) the doorbell's motion the phone arrived, for the nearest visit within the window. */
export function leadSeconds(arrival: number, visits: number[], windowMs = 5 * 60_000): number | null {
  const near = visits.map((v) => v - arrival).filter((d) => Math.abs(d) <= windowMs).sort((a, b) => Math.abs(a) - Math.abs(b))[0];
  return near === undefined ? null : near / 1000;
}
