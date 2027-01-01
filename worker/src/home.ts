import type { Env } from './env';
import { accessToken, Firestore, parseServiceAccount } from './firestore';

// A phone saying "I'm home" over cellular, before it is on the Wi-Fi: POST /home with the HOME_TOKEN secret.
// A trial: it only writes down when each signal came, in homes/{time}. Nothing reads it, least of all the door.

/** What can set off the phone's automation. Anything else is refused, so nothing typed on a phone is stored. */
export const SIGNALS = ['arrive', 'carplay', 'bluetooth', 'wifi', 'test'] as const;
export type Signal = (typeof SIGNALS)[number];

/** The same time whatever the guess, so the answer's speed gives nothing away. */
async function same(a: string, b: string): Promise<boolean> {
  const sha = async (s: string) => new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s)));
  const [x, y] = await Promise.all([sha(a), sha(b)]);
  return x.reduce((d, v, i) => d | (v ^ y[i]), 0) === 0;
}

const no = () => new Response('not found', { status: 404 });

export async function home(req: Request, env: Env, now: number): Promise<Response> {
  // A short token would be a mistake in the setup, not a smaller lock.
  if (!env.HOME_TOKEN || env.HOME_TOKEN.length < 20) return no();
  if (!await same(req.headers.get('authorization')?.trim() ?? '', `Bearer ${env.HOME_TOKEN}`)) return no();
  const how = new URL(req.url).searchParams.get('how') as Signal;
  if (!SIGNALS.includes(how)) return new Response('how?', { status: 400 });
  const sa = parseServiceAccount(env.SERVICE_ACCOUNT);
  if (!sa) return new Response('not set up', { status: 500 });
  try { await new Firestore(env.FIREBASE_PROJECT, await accessToken(sa, now)).set(`homes/${now}`, { at: now, how }); }
  catch { return new Response('not saved', { status: 502 }); }
  return new Response('saved');
}
