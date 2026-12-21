import { importPKCS8, SignJWT } from 'jose';
import { net } from './net';

// Firestore's REST API as the recorder's service account (rules don't apply to it, as for the recorder's Admin SDK).
// The account's key signs a one-hour JWT that Google's token endpoint swaps for an access token, once per tick.

export class FirestoreError extends Error {}

export interface ServiceAccount { client_email: string; private_key: string }

export function parseServiceAccount(secret: string | undefined): ServiceAccount | null {
  if (!secret) return null;
  try {
    const sa = JSON.parse(secret) as Partial<ServiceAccount>;
    return typeof sa.client_email === 'string' && typeof sa.private_key === 'string' ? { client_email: sa.client_email, private_key: sa.private_key } : null;
  } catch { return null; }
}

export async function accessToken(sa: ServiceAccount, now: number): Promise<string> {
  const iat = Math.floor(now / 1000);
  const assertion = await new SignJWT({ scope: 'https://www.googleapis.com/auth/datastore' })
    .setProtectedHeader({ alg: 'RS256', typ: 'JWT' })
    .setIssuer(sa.client_email).setAudience('https://oauth2.googleapis.com/token')
    .setIssuedAt(iat).setExpirationTime(iat + 3600)
    .sign(await importPKCS8(sa.private_key, 'RS256'));
  const r = await net.fetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion }),
  });
  if (!r.ok) { await r.body?.cancel(); throw new FirestoreError(`token ${r.status}`); }
  const t = (await r.json()) as { access_token?: string };
  if (!t.access_token) throw new FirestoreError('no access_token');
  return t.access_token;
}

type Value = Record<string, unknown>;

/** Firestore's typed values, flattened: strings, numbers, booleans, timestamps (ms), maps and arrays. */
export function plain(v: Value | undefined): unknown {
  if (!v) return undefined;
  if ('stringValue' in v) return v.stringValue;
  if ('integerValue' in v) return Number(v.integerValue);
  if ('doubleValue' in v) return Number(v.doubleValue);
  if ('booleanValue' in v) return v.booleanValue;
  if ('timestampValue' in v) return Date.parse(String(v.timestampValue));
  if ('nullValue' in v) return null;
  if ('mapValue' in v) return fields((v.mapValue as { fields?: Record<string, Value> }).fields);
  if ('arrayValue' in v) return ((v.arrayValue as { values?: Value[] }).values ?? []).map(plain);
  return undefined;
}
export const fields = (f: Record<string, Value> | undefined): Record<string, unknown> =>
  Object.fromEntries(Object.entries(f ?? {}).map(([k, v]) => [k, plain(v)]));

/** Plain values back into Firestore's: strings, booleans, null, and numbers (integers stay integers). */
export function typed(v: unknown): Value {
  if (v === null || v === undefined) return { nullValue: null };
  if (typeof v === 'string') return { stringValue: v };
  if (typeof v === 'boolean') return { booleanValue: v };
  if (typeof v === 'number') return Number.isInteger(v) ? { integerValue: String(v) } : { doubleValue: v };
  throw new FirestoreError(`unsupported value ${typeof v}`);
}

export interface Doc { name: string; fields: Record<string, unknown> }

export class Firestore {
  private root: string;
  constructor(project: string, private token: string) {
    this.root = `projects/${project}/databases/(default)/documents`;
  }
  private async call(url: string, init: RequestInit = {}): Promise<Response> {
    let r: Response;
    try { r = await net.fetch(url, { ...init, headers: { ...init.headers, authorization: `Bearer ${this.token}` } }); }
    catch { throw new FirestoreError('unreachable'); }
    return r;
  }
  /** A document's fields, or null when it doesn't exist. */
  async get(path: string): Promise<Record<string, unknown> | null> {
    const r = await this.call(`https://firestore.googleapis.com/v1/${this.root}/${path}`);
    if (r.status === 404) { await r.body?.cancel(); return null; }
    if (!r.ok) { await r.body?.cancel(); throw new FirestoreError(`get ${path}: ${r.status}`); }
    return fields(((await r.json()) as { fields?: Record<string, Value> }).fields);
  }
  /** Replaces the whole document. */
  async set(path: string, data: Record<string, unknown>): Promise<void> {
    const body = JSON.stringify({ fields: Object.fromEntries(Object.entries(data).map(([k, v]) => [k, typed(v)])) });
    const r = await this.call(`https://firestore.googleapis.com/v1/${this.root}/${path}`, { method: 'PATCH', headers: { 'content-type': 'application/json' }, body });
    await r.body?.cancel();
    if (!r.ok) throw new FirestoreError(`set ${path}: ${r.status}`);
  }
  /** Every document in every collection with this id (a collection-group read, unfiltered: no index needed). */
  async group(collectionId: string): Promise<Doc[]> {
    const r = await this.call(`https://firestore.googleapis.com/v1/${this.root}:runQuery`, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ structuredQuery: { from: [{ collectionId, allDescendants: true }] } }),
    });
    if (!r.ok) { await r.body?.cancel(); throw new FirestoreError(`query ${collectionId}: ${r.status}`); }
    const rows = (await r.json()) as { document?: { name: string; fields?: Record<string, Value> } }[];
    return rows.filter((x) => x.document).map((x) => ({ name: x.document!.name, fields: fields(x.document!.fields) }));
  }
  /** Deletes by full resource name (projects/…/documents/…). */
  async remove(name: string): Promise<void> {
    const r = await this.call(`https://firestore.googleapis.com/v1/${name}`, { method: 'DELETE' });
    await r.body?.cancel();
    if (!r.ok && r.status !== 404) throw new FirestoreError(`delete: ${r.status}`);
  }
}
