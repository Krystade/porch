import { expect, test } from 'vitest';
import { LockLine, lockStatus, refresh, relock, signIn } from '../src/smartrent.ts';

const reply = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status });
function fake(...answers: Response[]) {
  const calls: { url: string; method: string; body: any }[] = [];
  const get = (async (url: any, o: any = {}) => { calls.push({ url: String(url), method: o.method ?? 'GET', body: o.body && JSON.parse(o.body) }); return answers.shift()!; }) as typeof fetch;
  return { get, calls };
}
const ask = { email: 'a@example.com', password: 'pw', code: async () => '123' };

test('signs in, with a code only when asked for one', async () => {
  const plain = fake(reply({ data: { access_token: 'T', refresh_token: 'R', expires: 9 } }));
  expect(await signIn({ ...ask, code: async () => { throw new Error('not needed'); } }, plain.get)).toEqual({ access: 'T', refresh: 'R', expires: 9 });
  const tfa = fake(reply({ tfa_api_token: 'X' }), reply({ access_token: 'T2', refresh_token: 'R2', expires: 9 }), reply({ data: { access_token: 'T3', refresh_token: 'R3', expires: 10 } }));
  expect(await signIn(ask, tfa.get)).toEqual({ access: 'T2', refresh: 'R2', expires: 9 });
  expect(await refresh('R2', tfa.get)).toEqual({ access: 'T3', refresh: 'R3', expires: 10 });
  expect(tfa.calls[1].body).toEqual({ tfa_api_token: 'X', token: '123' });
});

test('a refusal is tried once and never repeats what the server said', async () => {
  const f = fake(reply({ errors: [{ code: 'unauthorized', description: 'a@example.com is wrong' }] }, 401));
  await expect(signIn(ask, f.get)).rejects.toThrow(/^SmartRent refused the sign-in: HTTP 401, unauthorized$/);
  expect(f.calls).toHaveLength(1);
});

test('reads locks only, with GETs, and shows no field values', async () => {
  const f = fake(reply([{ id: 7 }]), reply([
    { id: 1, type: 'thermostat', name: 'Heat', attributes: [] },
    { id: 2, type: 'entry_control', name: 'Front', online: true, battery_level: 30, attributes: [{ name: 'locked', state: 'true' }, { name: 'access_code', state: '9876' }] },
    { id: 3, type: 'entry_control', name: 'Side', attributes: [] },
  ]));
  const got = await lockStatus('T', f.get);
  expect(got).toEqual([
    { id: 2, name: 'Front', online: true, battery: 30, locked: true, fields: ['access_code', 'locked'] },
    { id: 3, name: 'Side', online: null, battery: null, locked: null, fields: [] },
  ]);
  expect(JSON.stringify(got)).not.toContain('9876');
  expect(f.calls.every((c) => c.method === 'GET')).toBe(true);
});

/** SmartRent's side of the line. `answer` says what the lock reports after a command (null: nothing). */
function socket(answer: (want: string) => string | null, join = 'ok') {
  const sent: any[] = [], on: Record<string, ((e: any) => void)[]> = {};
  const fire = (k: string, e: any = {}) => on[k]?.forEach((f) => f(e));
  const say = (event: string, p: object) => fire('message', { data: JSON.stringify([null, null, 'devices:5', event, p]) });
  const ws: any = { readyState: 1, addEventListener: (k: string, f: any) => (on[k] ??= []).push(f), close: () => { ws.readyState = 3; },
    send: (s: string) => { const m = JSON.parse(s); sent.push(m); queueMicrotask(() => {
      if (m[3] === 'phx_join') return say('phx_reply', { status: join });
      say('phx_reply', { status: 'ok' });   // accepted by the server: not the same as done by the lock
      const a = answer(m[4].attributes[0].value); if (a) say('attribute_state', { name: 'locked', last_read_state: a });
    }); } };
  queueMicrotask(() => fire('open'));
  return { ws, sent };
}

test('unlocks one lock with one command, and is done only when the lock reports it', async () => {
  const s = socket((w) => w), line = await LockLine.open('T', 5, () => s.ws);
  expect(await line.set(false)).toBe(true);
  expect(s.sent).toEqual([['null', 'null', 'devices:5', 'phx_join', {}],
    ['null', 'null', 'devices:5', 'update_attributes', { device_id: 5, attributes: [{ name: 'locked', value: 'false' }] }]]);
});

test("the server accepting a command, or the lock reporting the old state, doesn't count", async () => {
  for (const a of [null, 'false']) {
    const s = socket(() => a), line = await LockLine.open('T', 5, () => s.ws);
    expect(await line.set(true, 20)).toBe(false);
  }
});

test('refused access sends no command', async () => {
  const s = socket((w) => w, 'error');
  await expect(LockLine.open('T', 5, () => s.ws)).rejects.toThrow('refused');
  expect(s.sent).toHaveLength(1);
});

test('locking again keeps trying through a lost connection and a silent lock, then gives up loudly', async () => {
  let n = 0; const logs: string[] = [];
  const line = (ok: boolean) => ({ set: async () => ok, close() {} });
  expect(await relock(async () => { if (++n === 1) throw new Error('down'); return line(n === 3); }, (m) => logs.push(m), 4, 0)).toBe(true);
  expect([n, logs]).toEqual([3, ['down', 'no confirmation that it locked']]);
  expect(await relock(async () => line(false), () => {}, 2, 0)).toBe(false);
});
