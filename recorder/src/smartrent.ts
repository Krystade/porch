// Reads the door lock's status from SmartRent. Unofficial: SmartRent publishes no API; the addresses are the ones smartrent-py uses.
// Everything is a GET apart from signing in and LockLine, the one place that can lock or unlock.
const API = 'https://control.smartrent.com/api/v2';
export interface Ask { email: string; password: string; code: () => Promise<string> }
export interface LockStatus { id: number; name: string; online: boolean | null; battery: number | null; locked: boolean | null; fields: string[] }
type Fetch = typeof fetch;

const bool = (v: unknown) => (String(v) === 'true' ? true : String(v) === 'false' ? false : null);

/** Only the error's code and status: a reply can hold tokens or personal details. */
async function json(r: Response, what: string): Promise<any> {
  const body: any = await r.json().catch(() => null);
  const codes = Array.isArray(body?.errors) ? body.errors.map((e: any) => e?.code).filter((c: unknown) => typeof c === 'string') : [];
  if (!r.ok || body?.errors) throw new Error(`${what}: ${[`HTTP ${r.status}`, ...codes].join(', ')}`);
  if (!body) throw new Error(`${what}: the answer wasn't readable`);
  return body;
}

export interface Session { access: string; refresh: string; /** Seconds since 1970. */ expires: number }
function session(r: any): Session {
  if (typeof r.access_token !== 'string' || typeof r.refresh_token !== 'string') throw new Error('SmartRent signed in but sent no access token');
  return { access: r.access_token, refresh: r.refresh_token, expires: Number(r.expires) || 0 };
}

/** A new sign-in from an old one, without the password. */
export async function refresh(token: string, get: Fetch = fetch): Promise<Session> {
  const b = await json(await get(`${API}/tokens`, { method: 'POST', headers: { 'authorization-x-refresh': token } }), "SmartRent's sign-in could not be renewed");
  return session(b.data ?? b);
}

/** Signs in once. Nothing is saved or retried. */
export async function signIn(ask: Ask, get: Fetch = fetch): Promise<Session> {
  const post = async (data: object, what: string) => {
    const b = await json(await get(`${API}/sessions`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(data) }), what);
    return b.data ?? b;
  };
  let r = await post({ email: ask.email, password: ask.password }, 'SmartRent refused the sign-in');
  if (r.tfa_api_token) r = await post({ tfa_api_token: r.tfa_api_token, token: await ask.code() }, 'SmartRent refused the code');
  return session(r);
}

export async function lockStatus(token: string, get: Fetch = fetch): Promise<LockStatus[]> {
  const read = async (path: string, what: string): Promise<any[]> => {
    const b = await json(await get(`${API}${path}`, { headers: { authorization: `Bearer ${token}` } }), what);
    const list = b.data ?? b;
    if (!Array.isArray(list)) throw new Error(`${what}: unexpected answer`);
    return list;
  };
  const out: LockStatus[] = [];
  for (const hub of await read('/hubs', 'could not list hubs')) {
    for (const d of await read(`/hubs/${encodeURIComponent(hub.id)}/devices`, 'could not list devices')) {
      if (d.type !== 'entry_control') continue;
      const attrs: any[] = Array.isArray(d.attributes) ? d.attributes : [];
      out.push({
        id: Number(d.id), name: String(d.name ?? 'lock'), online: typeof d.online === 'boolean' ? d.online : null,
        battery: typeof d.battery_level === 'number' ? d.battery_level : null,
        locked: bool(attrs.find((a) => a?.name === 'locked')?.state),
        fields: attrs.map((a) => String(a?.name)).sort(),   // names only: values could include door codes
      });
    }
  }
  return out;
}

const SOCKET = 'wss://control.smartrent.com/socket/websocket';
type Open = (url: string, token: string) => WebSocket;
// The address holds the sign-in token: never log it.
const openSocket: Open = (url, token) => new WebSocket(url, { headers: { authorization: `Bearer ${token}` } } as any);

/** A live line to one lock. `reported` is what the lock itself last said, null until it says something. */
export class LockLine {
  reported: boolean | null = null;
  private waiters = new Set<() => void>();
  private constructor(private ws: WebSocket, private id: number) {}

  static async open(token: string, id: number, open: Open = openSocket, ms = 10_000): Promise<LockLine> {
    const ws = open(`${SOCKET}?token=${encodeURIComponent(token)}&vsn=2.0.0`, token), line = new LockLine(ws, id);
    try {
      await new Promise<void>((yes, no) => {
        const timer = setTimeout(() => no(new Error('SmartRent did not answer in time')), ms);
        const fail = (why: string) => { clearTimeout(timer); no(new Error(why)); };
        ws.addEventListener('open', () => ws.send(JSON.stringify(['null', 'null', `devices:${id}`, 'phx_join', {}])));
        ws.addEventListener('error', () => fail('could not connect to SmartRent'));
        ws.addEventListener('close', () => fail('SmartRent closed the connection'));
        ws.addEventListener('message', (m) => {
          let v: any; try { v = JSON.parse(String(m.data)); } catch { return; }
          if (!Array.isArray(v) || v[2] !== `devices:${id}`) return;
          const [, , , event, p] = v;
          if (event === 'phx_reply') { if (p?.status === 'ok') { clearTimeout(timer); yes(); } else fail('SmartRent refused access to the lock'); }
          else if (event === 'phx_error' || event === 'phx_close') fail('SmartRent refused access to the lock');
          else if (p?.name === 'locked' && bool(p.last_read_state) !== null) { line.reported = bool(p.last_read_state); line.waiters.forEach((w) => w()); }
        });
      });
    } catch (e) { ws.close(); throw e; }
    return line;
  }

  /** Sends one command. True once the lock itself reports the new state, false if it hasn't within `ms`. */
  async set(locked: boolean, ms = 20_000): Promise<boolean> {
    if (this.ws.readyState !== 1) throw new Error('the connection to SmartRent is closed');
    this.reported = null;
    this.ws.send(JSON.stringify(['null', 'null', `devices:${this.id}`, 'update_attributes', { device_id: this.id, attributes: [{ name: 'locked', value: String(locked) }] }]));
    return new Promise((r) => {
      const done = (v: boolean) => { clearTimeout(timer); this.waiters.delete(check); r(v); };
      const check = () => { if (this.reported === locked) done(true); };
      const timer = setTimeout(() => done(false), ms);
      this.waiters.add(check);
    });
  }
  close() { this.ws.close(); }
}

/** Locks the door and doesn't take one failure for an answer: a new connection each time. True once the lock confirms. */
export async function relock(connect: () => Promise<Pick<LockLine, 'set' | 'close'>>, log: (m: string) => void, tries = 4, wait = 2000): Promise<boolean> {
  for (let i = 0; i < tries; i++) {
    let line: Pick<LockLine, 'set' | 'close'> | null = null;
    try { line = await connect(); if (await line.set(true)) return true; log('no confirmation that it locked'); }
    catch (e) { log((e as Error).message); }
    finally { line?.close(); }
    if (i < tries - 1) await new Promise((r) => setTimeout(r, wait));
  }
  return false;
}
