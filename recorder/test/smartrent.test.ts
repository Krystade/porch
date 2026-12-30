import { expect, test } from 'vitest';
import { lockStatus, signIn } from '../src/smartrent.ts';

const reply = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status });
function fake(...answers: Response[]) {
  const calls: { url: string; method: string; body: any }[] = [];
  const get = (async (url: any, o: any = {}) => { calls.push({ url: String(url), method: o.method ?? 'GET', body: o.body && JSON.parse(o.body) }); return answers.shift()!; }) as typeof fetch;
  return { get, calls };
}
const ask = { email: 'a@example.com', password: 'pw', code: async () => '123' };

test('signs in, with a code only when asked for one', async () => {
  const plain = fake(reply({ data: { access_token: 'T' } }));
  expect(await signIn({ ...ask, code: async () => { throw new Error('not needed'); } }, plain.get)).toBe('T');
  const tfa = fake(reply({ tfa_api_token: 'X' }), reply({ access_token: 'T2' }));
  expect(await signIn(ask, tfa.get)).toBe('T2');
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
    { name: 'Front', online: true, battery: 30, locked: true, fields: ['access_code', 'locked'] },
    { name: 'Side', online: null, battery: null, locked: null, fields: [] },
  ]);
  expect(JSON.stringify(got)).not.toContain('9876');
  expect(f.calls.every((c) => c.method === 'GET')).toBe(true);
});
