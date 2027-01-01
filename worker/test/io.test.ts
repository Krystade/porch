import { importJWK, jwtVerify } from 'jose';
import { afterEach, describe, expect, it } from 'vitest';
import { accessToken, Firestore, parseServiceAccount, plain, typed } from '../src/firestore';
import { net } from '../src/net';
import { parseVapid, sendOne, vapidAuth } from '../src/send';
import worker from '../src/index';

const realFetch = net.fetch;
afterEach(() => { net.fetch = realFetch; });

// A throwaway pair, in web-push's format: base64url of the uncompressed point and of the private scalar.
const pair = (await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign'])) as CryptoKeyPair;
const jwk = (await crypto.subtle.exportKey('jwk', pair.privateKey)) as JsonWebKey;
const raw = new Uint8Array((await crypto.subtle.exportKey('raw', pair.publicKey)) as ArrayBuffer);
const b64u = (b: Uint8Array) => btoa(String.fromCharCode(...b)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const pub = b64u(raw);

describe('VAPID from the recorder\'s web-push pair', () => {
  it('signs a JWT the public key verifies, for the push service origin', async () => {
    const key = parseVapid(pub, jwk.d!)!;
    expect(key).not.toBeNull();
    const now = Date.UTC(2026, 11, 21);
    const header = await vapidAuth(key, 'https://web.push.apple.com/QW1hbmQ', 'https://krystade.github.io/porch/', now);
    const [, t, k] = /^vapid t=([^,]+), k=(.+)$/.exec(header)!;
    expect(k).toBe(pub);
    const { payload } = await jwtVerify(t, await importJWK({ kty: 'EC', crv: 'P-256', x: jwk.x, y: jwk.y }, 'ES256'), { currentDate: new Date(now) });
    expect(payload).toMatchObject({ aud: 'https://web.push.apple.com', sub: 'https://krystade.github.io/porch/', exp: now / 1000 + 12 * 3600 });
  });

  it('rejects missing or wrong-length keys', () => {
    expect(parseVapid(undefined, jwk.d)).toBeNull();
    expect(parseVapid(pub, undefined)).toBeNull();
    expect(parseVapid(pub.slice(0, 40), jwk.d)).toBeNull();
    expect(parseVapid(pub, 'AAAA')).toBeNull();
  });
});

describe('Firestore REST', () => {
  it('round-trips the values the watchdog stores', () => {
    for (const v of ['down', 1797849461165, null, true]) expect(plain(typed(v))).toBe(v);
  });

  it('reads the devices collection group and writes status/watchdog with integer timestamps', async () => {
    const calls: { url: string; init?: RequestInit }[] = [];
    net.fetch = async (input, init) => {
      calls.push({ url: String(input), init });
      if (String(input).endsWith(':runQuery')) return Response.json([
        { document: { name: 'projects/p/databases/(default)/documents/members/u/devices/d', fields: { offlineAlerts: { booleanValue: true }, subscription: { mapValue: { fields: { endpoint: { stringValue: 'https://x' } } } } } } },
        { readTime: '2026-12-21T00:00:00Z' },
      ]);
      return Response.json({});
    };
    const db = new Firestore('krystade-porch', 'tok');
    const docs = await db.group('devices');
    expect(docs).toEqual([{ name: 'projects/p/databases/(default)/documents/members/u/devices/d', fields: { offlineAlerts: true, subscription: { endpoint: 'https://x' } } }]);
    expect(JSON.parse(String(calls[0].init?.body))).toEqual({ structuredQuery: { from: [{ collectionId: 'devices', allDescendants: true }] } });
    expect(calls[0].url).toBe('https://firestore.googleapis.com/v1/projects/krystade-porch/databases/(default)/documents:runQuery');

    await db.set('status/watchdog', { state: 'down', since: 1797849461165, notifiedAt: null });
    expect(calls[1].init?.method).toBe('PATCH');
    expect(calls[1].url).toBe('https://firestore.googleapis.com/v1/projects/krystade-porch/databases/(default)/documents/status/watchdog');
    expect(JSON.parse(String(calls[1].init?.body)).fields).toEqual({ state: { stringValue: 'down' }, since: { integerValue: '1797849461165' }, notifiedAt: { nullValue: null } });
    expect((calls[1].init?.headers as Record<string, string>).authorization).toBe('Bearer tok');
  });

  it('parses a service account only when it has an email and a key', () => {
    expect(parseServiceAccount(JSON.stringify({ client_email: 'a@b', private_key: 'k', project_id: 'p' }))).toEqual({ client_email: 'a@b', private_key: 'k' });
    expect(parseServiceAccount('{"client_email":"a@b"}')).toBeNull();
    expect(parseServiceAccount('not json')).toBeNull();
  });
});

describe('HTTP', () => {
  it('answers GET / with ok and nothing else', async () => {
    const r = await worker.fetch(new Request('https://w.test/'));
    expect([r.status, await r.text()]).toEqual([200, 'ok']);
    expect((await worker.fetch(new Request('https://w.test/notify', { method: 'POST' }))).status).toBe(404);
    expect((await worker.fetch(new Request('https://w.test/status'))).status).toBe(404);
  });
});

describe('service-account token', () => {
  it('swaps an RS256 assertion for the datastore scope at Google\'s token endpoint', async () => {
    const rsa = (await crypto.subtle.generateKey({ name: 'RSASSA-PKCS1-v1_5', modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: 'SHA-256' }, true, ['sign', 'verify'])) as CryptoKeyPair;
    const der = new Uint8Array((await crypto.subtle.exportKey('pkcs8', rsa.privateKey)) as ArrayBuffer);
    const pem = `-----BEGIN PRIVATE KEY-----\n${btoa(String.fromCharCode(...der)).replace(/(.{64})/g, '$1\n')}\n-----END PRIVATE KEY-----\n`;
    let form: URLSearchParams | null = null, url = '';
    net.fetch = async (input, init) => { url = String(input); form = new URLSearchParams(String(init?.body)); return Response.json({ access_token: 'ya29.test' }); };
    const now = Date.UTC(2026, 11, 21);
    expect(await accessToken({ client_email: 'sa@krystade-porch.iam.gserviceaccount.com', private_key: pem }, now)).toBe('ya29.test');
    expect(url).toBe('https://oauth2.googleapis.com/token');
    expect(form!.get('grant_type')).toBe('urn:ietf:params:oauth:grant-type:jwt-bearer');
    const { payload, protectedHeader } = await jwtVerify(form!.get('assertion')!, rsa.publicKey, { currentDate: new Date(now) });
    expect(protectedHeader.alg).toBe('RS256');
    expect(payload).toMatchObject({ iss: 'sa@krystade-porch.iam.gserviceaccount.com', aud: 'https://oauth2.googleapis.com/token', scope: 'https://www.googleapis.com/auth/datastore', iat: now / 1000, exp: now / 1000 + 3600 });
  });
});

describe('one run', () => {
  const NOW = Date.UTC(2027, 0, 1, 12), MIN = 60_000;
  /** Runs the cron job against these documents; returns the alerts' topics. */
  const run = async (docs: Record<string, Record<string, unknown>>) => {
    const rsa = (await crypto.subtle.generateKey({ name: 'RSASSA-PKCS1-v1_5', modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: 'SHA-256' }, true, ['sign', 'verify'])) as CryptoKeyPair;
    const pem = `-----BEGIN PRIVATE KEY-----\n${btoa(String.fromCharCode(...new Uint8Array((await crypto.subtle.exportKey('pkcs8', rsa.privateKey)) as ArrayBuffer)))}\n-----END PRIVATE KEY-----`;
    const ua = (await crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits'])) as CryptoKeyPair;
    const keys = { p256dh: { stringValue: b64u(new Uint8Array((await crypto.subtle.exportKey('raw', ua.publicKey)) as ArrayBuffer)) }, auth: { stringValue: b64u(new Uint8Array(16)) } };
    const sent: string[] = [];
    net.fetch = async (input, init) => {
      const url = String(input);
      if (url.includes('oauth2')) return Response.json({ access_token: 't' });
      if (url.startsWith('https://push.test')) { sent.push((init!.headers as Record<string, string>).topic); return new Response(null, { status: 201 }); }
      if (url.endsWith(':runQuery')) return Response.json([{ document: { name: 'd', fields: { offlineAlerts: { booleanValue: true }, subscription: { mapValue: { fields: { endpoint: { stringValue: 'https://push.test/a' }, keys: { mapValue: { fields: keys } } } } } } } }]);
      const path = url.split('/documents/')[1];
      if (init?.method === 'PATCH') return Response.json({});
      return docs[path] ? Response.json({ fields: Object.fromEntries(Object.entries(docs[path]).map(([k, v]) => [k, typed(v)])) }) : new Response(null, { status: 404 });
    };
    await worker.scheduled({ scheduledTime: NOW } as ScheduledController, { FIREBASE_PROJECT: 'p', APP_URL: 'u', SERVICE_ACCOUNT: JSON.stringify({ client_email: 'a@b', private_key: pem }), VAPID_PUBLIC: pub, VAPID_PRIVATE: jwk.d!, VAPID_SUBJECT: 'https://x.test' } as never);
    return sent;
  };
  const up = { state: 'up', since: NOW - 600 * MIN, notifiedAt: null };
  const home = (rec: object = {}, door: object = {}) => ({ 'status/watchdog': up, 'status/recorder': { at: NOW - MIN, startedAt: NOW - 600 * MIN, lastRingPollAt: NOW - MIN, ...rec }, 'status/door': { at: NOW - MIN, ...door } });
  it('says nothing while all is well', async () => expect(await run(home())).toEqual([]));
  it('tells about the door program alone', async () => expect(await run(home({}, { at: NOW - 13 * MIN }))).toEqual(['porch-door']));
  it('tells about Ring, also when it was never read since the start', async () => {
    expect(await run(home({ lastRingPollAt: NOW - 21 * MIN }))).toEqual(['porch-ring']);
    expect(await run(home({ lastRingPollAt: null }))).toEqual(['porch-ring']);
  });
  it('a restart while Ring is out is no sign that it is back', async () => {
    const out = { 'status/watchdogRing': { state: 'down', since: NOW - 60 * MIN, notifiedAt: NOW - 40 * MIN } };
    expect(await run({ ...home({ lastRingPollAt: null, startedAt: NOW - 12 * MIN }), ...out })).toEqual([]);
    expect(await run({ ...home(), ...out })).toEqual(['porch-ring']);
  });
  it('a PC that is off is one alert, also when the door went quiet a minute before', async () => {
    expect(await run(home({ at: NOW - 9.5 * MIN }, { at: NOW - 10.5 * MIN }))).toEqual([]);
    expect(await run(home({ at: NOW - 30 * MIN, lastRingPollAt: NOW - 30 * MIN }, { at: NOW - 30 * MIN }))).toEqual(['porch-recorder']);
  });
});

describe('sendOne', () => {
  it('posts an aes128gcm body with the VAPID header and returns the push service status', async () => {
    const ua = (await crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits'])) as CryptoKeyPair;
    const p256dh = b64u(new Uint8Array((await crypto.subtle.exportKey('raw', ua.publicKey)) as ArrayBuffer));
    const auth = b64u(crypto.getRandomValues(new Uint8Array(16)));
    let seen: { url: string; headers: Record<string, string>; body: Uint8Array } | null = null;
    net.fetch = async (input, init) => { seen = { url: String(input), headers: init?.headers as Record<string, string>, body: init?.body as Uint8Array }; return new Response(null, { status: 410 }); };
    const status = await sendOne({ name: 'n', endpoint: 'https://push.test/abc', p256dh, auth }, { title: 't', body: 'b', url: 'u', tag: 'porch-recorder', kind: 'offline' }, 'vapid t=x, k=y');
    expect(status).toBe(410);
    expect(seen!.url).toBe('https://push.test/abc');
    expect(seen!.headers).toMatchObject({ authorization: 'vapid t=x, k=y', 'content-encoding': 'aes128gcm', urgency: 'high', topic: 'porch-recorder' });
    expect(seen!.body.byteLength).toBeGreaterThan(86);
    net.fetch = async () => { throw new Error('offline'); };
    expect(await sendOne({ name: 'n', endpoint: 'https://push.test/abc', p256dh, auth }, { title: 't', body: 'b', url: 'u', tag: 'x', kind: 'offline' }, 'v')).toBe(0);
  });
});
