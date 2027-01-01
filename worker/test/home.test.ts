import { afterEach, describe, expect, it } from 'vitest';
import worker from '../src/index';
import type { Env } from '../src/env';
import { net } from '../src/net';

const real = net.fetch;
afterEach(() => { net.fetch = real; });

const keys = (await crypto.subtle.generateKey({ name: 'RSASSA-PKCS1-v1_5', modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: 'SHA-256' }, true, ['sign', 'verify'])) as CryptoKeyPair;
const der = new Uint8Array((await crypto.subtle.exportKey('pkcs8', keys.privateKey)) as ArrayBuffer);
const pem = `-----BEGIN PRIVATE KEY-----\n${btoa(String.fromCharCode(...der))}\n-----END PRIVATE KEY-----`;
const TOKEN = 'a-made-up-token-for-this-test';
const env = (more: Partial<Env> = {}): Env => ({ FIREBASE_PROJECT: 'p', APP_URL: 'https://x/', SERVICE_ACCOUNT: JSON.stringify({ client_email: 'a@b', private_key: pem }), HOME_TOKEN: TOKEN, ...more });
const ask = (e: Env, auth: string | null = `Bearer ${TOKEN}`, how = '?how=arrive', method = 'POST') =>
  worker.fetch(new Request(`https://w/home${how}`, { method, headers: auth === null ? {} : { authorization: auth } }), e);
/** Google answers; what was written is kept. */
function google(status = 200) {
  const calls: { url: string; body: string }[] = [];
  net.fetch = async (i, init) => { calls.push({ url: String(i), body: String(init?.body) }); return String(i).includes('oauth2') ? Response.json({ access_token: 't' }) : Response.json({}, { status }); };
  return calls;
}

describe("a phone's I'm home", () => {
  it('writes down when it came and what set it off, nothing else', async () => {
    const calls = google(), before = Date.now();
    const r = await ask(env());
    expect([r.status, await r.text()]).toEqual([200, 'saved']);
    const [, id] = /\/documents\/homes\/(\d+)$/.exec(calls[1].url)!;
    expect(Number(id)).toBeGreaterThanOrEqual(before);
    expect(JSON.parse(calls[1].body)).toEqual({ fields: { at: { integerValue: id }, how: { stringValue: 'arrive' } } });
    expect(calls).toHaveLength(2);
  });
  it('asks Google nothing for a wrong, missing or unset token, or another method', async () => {
    const calls = google();
    for (const r of [ask(env(), 'Bearer nope'), ask(env(), null), ask(env(), TOKEN), ask(env({ HOME_TOKEN: undefined }), 'Bearer undefined'), ask(env({ HOME_TOKEN: '' }), 'Bearer '),
      ask(env({ HOME_TOKEN: 'short' }), 'Bearer short'), ask(env(), undefined, '?how=arrive', 'GET')]) expect((await r).status).toBe(404);
    expect(calls).toHaveLength(0);
  });
  it('refuses a signal it does not know, and says when it could not be saved', async () => {
    const calls = google();
    expect((await ask(env(), undefined, '?how=hello')).status).toBe(400);
    expect((await ask(env(), undefined, '')).status).toBe(400);
    expect(calls).toHaveLength(0);
    google(500);
    expect((await ask(env())).status).toBe(502);
  });
});
