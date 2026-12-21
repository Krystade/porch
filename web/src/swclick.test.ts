import { describe, expect, it } from 'vitest';
import { openFromNotification, OPEN_MSG, type ClientsLike, type WinLike } from './swclick';

const SCOPE = 'https://x.test/porch/';
function win(o: { navigateThrows?: boolean; url?: string } = {}) {
  const log: string[] = [];
  const w: WinLike = {
    url: o.url ?? SCOPE,
    navigate: async (u) => { if (o.navigateThrows) throw new TypeError('not controlled'); log.push(`navigate ${u}`); return w; },
    focus: async () => { log.push('focus'); },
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
});
