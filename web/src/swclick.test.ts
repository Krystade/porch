import { describe, expect, it } from 'vitest';
import { openFromNotification, OPEN_MSG, type ClientsLike, type WinLike } from './swclick';

const SCOPE = 'https://x.test/porch/';
function win(o: { navigateThrows?: boolean; url?: string; focusThrows?: boolean; focused?: boolean; name?: string; log?: string[] } = {}) {
  const log: string[] = o.log ?? [];
  const tag = o.name ? `${o.name} ` : '';
  const w: WinLike = {
    url: o.url ?? SCOPE,
    focused: o.focused,
    navigate: async (u) => { if (o.navigateThrows) throw new TypeError('not controlled'); log.push(`${tag}navigate ${u}`); return w; },
    focus: async () => { if (o.focusThrows) throw new Error('InvalidAccessError'); log.push(`${tag}focus`); },
    postMessage: (m) => { log.push(`message ${JSON.stringify(m)}`); },
  };
  return { w, log };
}
const clients = (wins: WinLike[], log: string[]): ClientsLike => ({
  matchAll: async () => wins,
  openWindow: async (u) => { log.push(`open ${u}`); },
});

describe('notification tap', () => {
  const url = `${SCOPE}?e=1&live=1`;
  it('navigates and focuses a window this worker controls', async () => {
    const { w, log } = win();
    expect(await openFromNotification(clients([w], log), url, SCOPE)).toBe('navigated');
    expect(log).toEqual([`navigate ${url}`, 'focus']);
  });
  it('a window it does not control (navigate rejects) still gets the URL and focus, instead of nothing happening', async () => {
    const { w, log } = win({ navigateThrows: true });
    expect(await openFromNotification(clients([w], log), url, SCOPE)).toBe('messaged');
    expect(log).toEqual([`message ${JSON.stringify({ type: OPEN_MSG, url })}`, 'focus']);
  });
  it('no Porch window: opens one', async () => {
    const { w, log } = win({ url: 'https://other.test/' });
    expect(await openFromNotification(clients([w], log), url, SCOPE)).toBe('opened');
    expect(log).toEqual([`open ${url}`]);
  });
  it('navigated but focus throws: done, never a second window', async () => {
    const { w, log } = win({ focusThrows: true });
    expect(await openFromNotification(clients([w], log), url, SCOPE)).toBe('navigated');
    expect(log).toEqual([`navigate ${url}`]);
  });
  it('messaged but focus throws: done, never a second window', async () => {
    const { w, log } = win({ navigateThrows: true, focusThrows: true });
    expect(await openFromNotification(clients([w], log), url, SCOPE)).toBe('messaged');
    expect(log).toEqual([`message ${JSON.stringify({ type: OPEN_MSG, url })}`]);
  });
  it('prefers a window this worker controls over a focused one it does not', async () => {
    const log: string[] = [];
    const ctl = win({ name: 'ctl', log }).w, unc = win({ name: 'unc', navigateThrows: true, focused: true, log }).w;
    const c: ClientsLike = {
      matchAll: async (o) => (o.includeUncontrolled ? [unc, ctl] : [ctl]),
      openWindow: async (u) => { log.push(`open ${u}`); },
    };
    expect(await openFromNotification(c, url, SCOPE)).toBe('navigated');
    expect(log).toEqual([`ctl navigate ${url}`, 'ctl focus']);
  });
});
