/** Turns "heard from the phone" moments into arrivals: it joined the Wi-Fi (`joined`) after a long enough silence. Silence
 * alone isn't enough: an iPhone asleep at home once ignored pings for 156 s, then simply answered again. */
export const JOIN_SLACK_MS = 10_000;
export class ArrivalTracker {
  private last: number | null = null;
  private woke: { at: number; awayMs: number } | null = null;
  constructor(private awayMs: number) {}
  /** Null unless this is an arrival. The first time ever is not one: the phone may have been home all along. */
  heard(at: number, joined: boolean): { awayMs: number } | null {
    const gap = this.last == null ? 0 : at - this.last;
    this.last = Math.max(at, this.last ?? at);
    if (gap >= this.awayMs) this.woke = { at, awayMs: gap };
    // Another sign of the phone can beat the join request by a moment.
    if (!joined || !this.woke || at - this.woke.at > JOIN_SLACK_MS) return null;
    const { awayMs } = this.woke;
    this.woke = null;
    return { awayMs };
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

/** For each device: how many of these visits it joined the Wi-Fi around (up to 5 min before, 2 min after), most first.
 * One visit proves nothing: a neighbour in the same room arrives at the same moment. */
export function joinsNear(visits: number[], joins: { mac: string; at: number }[]): { mac: string; visits: number }[] {
  const n = new Map<string, number>();
  for (const v of visits) for (const mac of new Set(joins.filter((j) => j.at >= v - 5 * 60_000 && j.at <= v + 2 * 60_000).map((j) => j.mac))) n.set(mac, (n.get(mac) ?? 0) + 1);
  return [...n].map(([mac, c]) => ({ mac, visits: c })).sort((a, b) => b.visits - a.visits);
}
