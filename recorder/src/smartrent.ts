// Reads the door lock's status from SmartRent. Unofficial: SmartRent publishes no API; the addresses are the ones smartrent-py uses.
// Read-only: apart from signing in, everything here is a GET, and there is no code to lock or unlock.
const API = 'https://control.smartrent.com/api/v2';
export interface Ask { email: string; password: string; code: () => Promise<string> }
export interface LockStatus { name: string; online: boolean | null; battery: number | null; locked: boolean | null; fields: string[] }
type Fetch = typeof fetch;

/** Only the error's code and status: a reply can hold tokens or personal details. */
async function json(r: Response, what: string): Promise<any> {
  const body: any = await r.json().catch(() => null);
  const codes = Array.isArray(body?.errors) ? body.errors.map((e: any) => e?.code).filter((c: unknown) => typeof c === 'string') : [];
  if (!r.ok || body?.errors) throw new Error(`${what}: ${[`HTTP ${r.status}`, ...codes].join(', ')}`);
  if (!body) throw new Error(`${what}: the answer wasn't readable`);
  return body;
}

/** Signs in once and returns a short-lived access token. Nothing is saved or retried. */
export async function signIn(ask: Ask, get: Fetch = fetch): Promise<string> {
  const post = async (data: object, what: string) => {
    const b = await json(await get(`${API}/sessions`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(data) }), what);
    return b.data ?? b;
  };
  let r = await post({ email: ask.email, password: ask.password }, 'SmartRent refused the sign-in');
  if (r.tfa_api_token) r = await post({ tfa_api_token: r.tfa_api_token, token: await ask.code() }, 'SmartRent refused the code');
  if (typeof r.access_token !== 'string') throw new Error('SmartRent signed in but sent no access token');
  return r.access_token;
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
      const locked = attrs.find((a) => a?.name === 'locked')?.state;
      out.push({
        name: String(d.name ?? 'lock'), online: typeof d.online === 'boolean' ? d.online : null,
        battery: typeof d.battery_level === 'number' ? d.battery_level : null,
        locked: String(locked) === 'true' ? true : String(locked) === 'false' ? false : null,
        fields: attrs.map((a) => String(a?.name)).sort(),   // names only: values could include door codes
      });
    }
  }
  return out;
}
