// Signs in to Ring as a brand-new device. ring-client-api's own login derives the device ID from this PC's hardware, so
// signing in again reuses the old one, and some users report Ring stops pushing to an ID it knows (dgreif/ring#1829, #1860).
// The ID travels inside the saved token, so the recorder keeps using it across restarts.
import { randomUUID } from 'node:crypto';
import { dirname, join } from 'node:path';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
import { writeAtomic } from './ops.ts';

export interface LoginIo { ask(q: string): Promise<string>; askHidden(q: string): Promise<string>; say(m: string): void }
export interface LoginClient { promptFor2fa?: string; getCurrentAuth(): Promise<{ refresh_token: string }>; getAuth(code: string): Promise<{ refresh_token: string }> }
export type MakeClient = (o: { email: string; password: string; systemId: string; controlCenterDisplayName: string }) => LoginClient;

export async function signIn(file: string, io: LoginIo, makeClient: MakeClient, name = 'Porch recorder') {
  const email = await io.ask('Ring email: '), password = await io.askHidden('Ring password: ');
  const client = makeClient({ email, password, systemId: randomUUID(), controlCenterDisplayName: name });
  let auth: { refresh_token: string } | null = null;
  try { auth = await client.getCurrentAuth(); }
  catch (e) {
    if (!client.promptFor2fa) throw e;
    io.say(client.promptFor2fa);
  }
  while (!auth) {
    const code = await io.ask('2FA code: ');
    auth = await client.getAuth(code).catch(() => { io.say('That code was refused. Try again.'); return null; });
  }
  writeAtomic(file, auth.refresh_token);
}

/** ring-client-api doesn't export its client or prompts, so load them by file path. */
export async function ringLogin(file: string, name?: string) {
  const lib = dirname(createRequire(import.meta.url).resolve('ring-client-api'));
  const { RingRestClient } = await import(pathToFileURL(join(lib, 'rest-client.js')).href);
  const { requestInput, requestHiddenInput } = await import(pathToFileURL(join(lib, 'util.js')).href);
  await signIn(file, { ask: requestInput, askHidden: requestHiddenInput, say: (m) => console.log(m) }, (o) => new RingRestClient(o), name);
}
