// One alert for one stay. While motion keeps coming it is still the same visit, but the door is never quiet for longer
// than MAX_MS on that account: whoever comes next should be heard.
const MAX_MS = 5 * 60_000;
export class Stays {
  private m = new Map<string, { told: number; last: number }>();
  constructor(private gapMs: number) {}
  /** True: part of a visit already alerted under one of `keys`. False: a new one, noted under the first key. */
  same(at: number, ...keys: string[]): boolean {
    const s = keys.map((k) => this.m.get(k)).filter((v) => v !== undefined).sort((a, b) => b.last - a.last)[0];
    const same = !!s && Math.abs(at - s.last) < this.gapMs && at - s.told < MAX_MS;
    this.m.set(keys[0], same ? { told: s.told, last: Math.max(s.last, at) } : { told: at, last: at });
    return same;
  }
  /** An alert went out regardless. */
  told(key: string, at: number) { this.m.set(key, { told: at, last: at }); }
}
