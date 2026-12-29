import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { signIn } from '../src/ring-auth.ts';

const setup = (o: { twoFactor?: boolean; wrongFirst?: boolean } = {}) => {
  const made: any[] = [], said: string[] = [], file = join(mkdtempSync(join(tmpdir(), 'porch-login-')), 'token.txt');
  let codes = 0;
  const makeClient = (opts: any) => {
    made.push(opts);
    return { promptFor2fa: o.twoFactor ? 'Please enter the code sent to your phone' : undefined,
      getCurrentAuth: async () => { if (o.twoFactor) throw new Error('2fa'); return { refresh_token: 'tok' }; },
      getAuth: async (code: string) => { codes++; if (o.wrongFirst && codes === 1) throw new Error('Verification Code'); return { refresh_token: `tok-${code}` }; } };
  };
  const io = { ask: async (q: string) => (/code/i.test(q) ? '123456' : 'me@example.com'), askHidden: async () => 'pw', say: (m: string) => said.push(m) };
  return { made, said, file, io, makeClient, codes: () => codes };
};

describe('Ring sign-in', () => {
  it('uses a new device identity every time (Ring can stop pushing to an old one) and saves the token', async () => {
    const s = setup();
    await signIn(s.file, s.io, s.makeClient);
    await signIn(s.file, s.io, s.makeClient);
    expect(s.made[0].systemId).toMatch(/^[0-9a-f-]{36}$/);
    expect(s.made[1].systemId).not.toBe(s.made[0].systemId);
    expect(readFileSync(s.file, 'utf8')).toBe('tok');
  });
  it('asks for the 2FA code again when it was wrong', async () => {
    const s = setup({ twoFactor: true, wrongFirst: true });
    await signIn(s.file, s.io, s.makeClient);
    expect(s.codes()).toBe(2);
    expect(readFileSync(s.file, 'utf8')).toBe('tok-123456');
  });
  it('a refused password throws and saves nothing', async () => {
    const s = setup();
    const bad = () => ({ promptFor2fa: undefined, getCurrentAuth: async () => { throw new Error('wrong password'); }, getAuth: async () => ({ refresh_token: 'x' }) });
    await expect(signIn(s.file, s.io, bad)).rejects.toThrow('wrong password');
    expect(() => readFileSync(s.file)).toThrow();
  });
});
