import { encryptNotification } from '@block65/webcrypto-web-push';
import { importJWK, SignJWT } from 'jose';
import { net } from './net';
import type { Device, PushBody } from './watchdog';

// Web Push with the recorder's own VAPID pair, so the phones' existing subscriptions accept it.

export interface VapidKey { jwk: JsonWebKey; publicKey: string }

const unb64u = (s: string) => Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0));

/** The pair as web-push stores it (base64url: the 65-byte uncompressed public point, the 32-byte private scalar), or null. */
export function parseVapid(publicKey: string | undefined, privateKey: string | undefined): VapidKey | null {
  if (!publicKey || !privateKey) return null;
  try {
    const pub = unb64u(publicKey), d = unb64u(privateKey);
    if (pub.length !== 65 || pub[0] !== 4 || d.length !== 32) return null;
    const b64u = (b: Uint8Array) => btoa(String.fromCharCode(...b)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
    return { jwk: { kty: 'EC', crv: 'P-256', x: b64u(pub.slice(1, 33)), y: b64u(pub.slice(33)), d: b64u(d) }, publicKey };
  } catch { return null; }
}

/** The VAPID `Authorization` header for a push service (RFC 8292), valid 12 h (Apple wants under 24 h). */
export async function vapidAuth(key: VapidKey, endpoint: string, subject: string, now: number): Promise<string> {
  const aud = new URL(endpoint).origin;
  const jwt = await new SignJWT({ aud, sub: subject, exp: Math.floor(now / 1000) + 12 * 3600 })
    .setProtectedHeader({ typ: 'JWT', alg: 'ES256' }).sign(await importJWK(key.jwk, 'ES256'));
  return `vapid t=${jwt}, k=${key.publicKey}`;
}

/** One push, encrypted for the device (RFC 8291, aes128gcm). The push service's status, or 0 when unreachable. */
export async function sendOne(d: Device, payload: PushBody, authorization: string): Promise<number> {
  try {
    const body = await encryptNotification({ endpoint: d.endpoint, expirationTime: null, keys: { p256dh: d.p256dh, auth: d.auth } },
      new TextEncoder().encode(JSON.stringify(payload)), { pad: false });
    const r = await net.fetch(d.endpoint, {
      method: 'POST',
      // Six hours to reach a phone that's off; `topic` lets "back online" replace an undelivered "offline", and nothing else.
      headers: { authorization, ttl: '21600', urgency: 'high', topic: payload.tag, 'content-encoding': 'aes128gcm', 'content-type': 'application/octet-stream' },
      body,
    });
    await r.body?.cancel();
    return r.status;
  } catch { return 0; }
}
