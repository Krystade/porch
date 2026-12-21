// TURN relay for Live view. If recorder/.secrets/turn.json exists ({ keyId, apiToken } of a Cloudflare Realtime TURN key),
// the PC mints short-lived credentials every hour and writes them to status/ice, which members read (nobody writes).
// Both ends then use STUN + TURN; without the file, or if minting fails, both fall back to STUN only.
// API: https://developers.cloudflare.com/realtime/turn/generate-credentials/
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Firestore } from 'firebase-admin/firestore';
import { SECRETS } from './config.ts';

export interface IceServer { urls: string | string[]; username?: string; credential?: string }
export const STUN: IceServer[] = [{ urls: 'stun:stun.l.google.com:19302' }];
/** Credentials live 4 h and are re-minted hourly, so whatever a phone reads is good for a 30 min session. */
export const TURN_TTL_S = 4 * 3600;
const REFRESH_MS = 3600_000;

type Fetch = (url: string, init: { method: string; headers: Record<string, string>; body: string }) => Promise<{ ok: boolean; status: number; json(): Promise<any> }>;

export async function mintIce(key: { keyId: string; apiToken: string }, fetcher: Fetch = fetch as any, now = Date.now()) {
  const r = await fetcher(`https://rtc.live.cloudflare.com/v1/turn/keys/${encodeURIComponent(key.keyId)}/credentials/generate-ice-servers`, {
    method: 'POST', headers: { Authorization: `Bearer ${key.apiToken}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ ttl: TURN_TTL_S }),
  });
  if (!r.ok) throw new Error(`TURN credentials: HTTP ${r.status}`);
  const j = await r.json();
  const iceServers = (Array.isArray(j.iceServers) ? j.iceServers : [j.iceServers]).filter(Boolean) as IceServer[];
  if (!iceServers.some((s) => [s.urls].flat().some((u) => u.startsWith('turn')))) throw new Error('TURN credentials: no relay in the reply');
  return { iceServers, expires: now + TURN_TTL_S * 1000 };
}

/** The PC is on home Wi-Fi with UDP: STUN plus the UDP relays only (each extra TURN URL is one more allocation to wait for). */
export function pcIceServers(doc: { iceServers?: IceServer[]; expires?: number } | null, now = Date.now()): IceServer[] {
  if (!doc?.iceServers || !doc.expires || doc.expires < now + 35 * 60_000) return STUN;
  const out: IceServer[] = [...STUN];
  for (const s of doc.iceServers) {
    const urls = [s.urls].flat().filter((u) => /^turn:[^?]+\?transport=udp$/.test(u)).slice(0, 1);
    if (urls.length) out.push({ urls, username: s.username, credential: s.credential });
  }
  return out;
}

/** Mints now and hourly when turn.json exists. Returns the latest status/ice contents for the PC's own peer connections. */
export function scheduleTurn(db: Firestore, log: (m: string) => void, file = join(SECRETS, 'turn.json')) {
  let latest: { iceServers: IceServer[]; expires: number } | null = null;
  const none = { current: () => latest, stop: () => {} };
  if (!existsSync(file)) { log('live: no turn.json, STUN only'); return none; }
  // A bad file must not stop the recorder from starting: say so and carry on with STUN.
  let key: { keyId: string; apiToken: string };
  try {
    key = JSON.parse(readFileSync(file, 'utf8'));
    if (typeof key?.keyId !== 'string' || typeof key.apiToken !== 'string') throw new Error('needs keyId and apiToken');
  } catch (e) {
    // Not JSON.parse's message: it quotes the file, and the file holds the API token.
    log(`live: turn.json unusable (${e instanceof SyntaxError ? 'not valid JSON' : (e as Error).message}), STUN only`);
    return none;
  }
  const tick = async () => {
    try {
      latest = await mintIce(key);
      await db.doc('status/ice').set(latest);
    } catch (e) { log(`live: ${(e as Error).message}; phones keep the last relay until it expires, then STUN`); }
  };
  tick();
  const t = setInterval(tick, REFRESH_MS);
  return { current: () => latest, stop: () => clearInterval(t) };
}
