import { useEffect, useMemo, useState } from 'react';
import { clearIndexedDbPersistence, collection, disableNetwork, doc, enableNetwork, onSnapshot, orderBy, query, setDoc, terminate, where, type FirestoreError } from 'firebase/firestore';
import { signOut } from 'firebase/auth';
import { getDownloadURL, ref } from 'firebase/storage';
import { auth, db, storage } from './firebase';
import type { PersonInfo } from './access';
import { colorsOf } from './colors';
import type { PorchEvent, RecorderStatus, StorageStatus } from './types';

/** A live query: data stays null while loading, an error is kept apart from an empty answer, and fromCache says the
 * answer came from this phone's saved copy (no connection). retry() forces a reconnect and listens again. */
export interface Live<T> { data: T | null; error: string | null; fromCache: boolean; retry: () => void; /** a first snapshot (cache or server) has arrived */ loaded?: boolean }
type LiveState<T> = Omit<Live<T>, 'retry'>;

/** Drops and reopens Firestore's connection (skips its backoff), for Retry buttons. */
export async function reconnect() { await disableNetwork(db).catch(() => {}); await enableNetwork(db).catch(() => {}); }

function useRetry(): [number, () => void] {
  const [n, setN] = useState(0);
  return [n, () => { reconnect().finally(() => setN((x) => x + 1)); }];
}
const code = (e: unknown) => (e as FirestoreError).code ?? 'unknown';

export function useDayEvents(start: number, end: number): Live<PorchEvent[]> {
  const [st, setSt] = useState<LiveState<PorchEvent[]>>({ data: null, error: null, fromCache: false });
  const [n, retry] = useRetry();
  useEffect(() => {
    setSt({ data: null, error: null, fromCache: false });
    const q = query(collection(db, 'events'), where('at', '>=', start), where('at', '<', end), orderBy('at', 'desc'));
    return onSnapshot(q, { includeMetadataChanges: true },
      (s) => setSt({ data: s.docs.map((d) => ({ id: d.id, ...(d.data() as Omit<PorchEvent, 'id'>) })), error: null, fromCache: s.metadata.fromCache }),
      (e) => setSt((o) => ({ ...o, error: code(e) })));
  }, [start, end, n]);
  return { ...st, retry };
}

export function useRecorderStatus(): Live<RecorderStatus> {
  const [st, setSt] = useState<LiveState<RecorderStatus>>({ data: null, error: null, fromCache: false, loaded: false });
  const [n, retry] = useRetry();
  useEffect(() => onSnapshot(doc(db, 'status', 'recorder'), { includeMetadataChanges: true },
    (d) => setSt({ data: d.exists() ? (d.data() as RecorderStatus) : null, error: null, fromCache: d.metadata.fromCache, loaded: true }),
    (e) => setSt((o) => ({ ...o, error: code(e) }))), [n]);
  return { ...st, retry };
}

/** Sign out and leave nothing behind on this phone: Firestore's saved copy of the visits (IndexedDB) and the saved
 * clip links go too. The Firestore instance can't be used after that, so the app reloads to the code screen. */
export async function signOutHere() {
  leaving = true;
  try { await signOut(auth); } finally {
    try { localStorage.removeItem(URLS_KEY); } catch { /* private mode */ }
    await terminate(db).catch(() => {});
    await clearIndexedDbPersistence(db).catch(() => {});   // fails only if another Porch tab still has it open
    location.reload();
  }
}

/** navigator.onLine, kept current. */
export function useOnline() {
  const [on, setOn] = useState(() => navigator.onLine !== false);
  useEffect(() => {
    const f = () => setOn(navigator.onLine !== false);
    addEventListener('online', f); addEventListener('offline', f);
    return () => { removeEventListener('online', f); removeEventListener('offline', f); };
  }, []);
  return on;
}

/** No connection: the browser says offline, or Firestore has answered only from the saved copy for a few seconds
 * (a normal start shows the saved copy for a moment before the server catches up). */
export function useOffline(fromCache: boolean, graceMs = 4000) {
  const online = useOnline();
  const [stale, setStale] = useState(false);
  useEffect(() => {
    if (!fromCache) { setStale(false); return; }
    const t = setTimeout(() => setStale(true), graceMs);
    return () => clearTimeout(t);
  }, [fromCache, graceMs]);
  return !online || stale;
}

/** Whether an old answer may be taken at face value. checking: it's the saved copy, or the app only just came back to the
 * front and iOS had cut its connection, so a PC that is fine would look dead for a moment. */
export type Net = 'ok' | 'checking' | 'offline';
export function useNet(fromCache: boolean, settleMs = 6000): Net {
  const offline = useOffline(fromCache);
  const [woke, setWoke] = useState(false);
  useEffect(() => {
    let t: ReturnType<typeof setTimeout>;
    const vis = () => { clearTimeout(t); if (document.hidden) return; setWoke(true); t = setTimeout(() => setWoke(false), settleMs); };
    document.addEventListener('visibilitychange', vis);
    return () => { clearTimeout(t); document.removeEventListener('visibilitychange', vis); };
  }, [settleMs]);
  return offline ? 'offline' : fromCache || woke ? 'checking' : 'ok';
}

/** True once `on` has stayed true for `ms` (for "still loading" hints). */
export function useAfter(on: boolean, ms: number) {
  const [late, setLate] = useState(false);
  useEffect(() => {
    setLate(false);
    if (!on) return;
    const t = setTimeout(() => setLate(true), ms);
    return () => clearTimeout(t);
  }, [on, ms]);
  return on && late;
}

// Download URLs are stable, so they are kept on the phone: a saved visit can show its picture offline from the HTTP cache.
const URLS_KEY = 'porch.urls';
const savedUrls: Record<string, string> = (() => { try { return JSON.parse(localStorage.getItem(URLS_KEY) ?? '{}'); } catch { return {}; } })();
/** Signing out: a link still on its way must not be saved again behind the wipe. */
let leaving = false;
function remember(path: string, url: string | null) {
  if (leaving) return;
  if (url) savedUrls[path] = url; else delete savedUrls[path];
  const keys = Object.keys(savedUrls);
  for (const k of keys.slice(0, Math.max(0, keys.length - 400))) delete savedUrls[k];
  try { localStorage.setItem(URLS_KEY, JSON.stringify(savedUrls)); } catch { /* full or private mode */ }
}
const pending = new Map<string, Promise<string>>();
export interface FileUrl { url: string | null; error: string | null; retry: () => void; failed: () => void }
/** Download URL for a Storage path. A failure stays a failure (with retry) instead of looking like "no picture". */
export function useFileUrl(path?: string | null): FileUrl {
  const [st, setSt] = useState<{ url: string | null; error: string | null }>(() => ({ url: path ? savedUrls[path] ?? null : null, error: null }));
  const [n, setN] = useState(0);
  useEffect(() => {
    if (!path) { setSt({ url: null, error: null }); return; }
    if (savedUrls[path]) { setSt({ url: savedUrls[path], error: null }); return; }
    setSt({ url: null, error: null });
    let live = true;
    if (!pending.has(path)) {
      pending.set(path, getDownloadURL(ref(storage, path)).then((u) => { remember(path, u); return u; }).finally(() => pending.delete(path)));
    }
    pending.get(path)!.then((u) => { if (live) setSt({ url: u, error: null }); }, (e) => { if (live) setSt({ url: null, error: (e as { code?: string }).code ?? 'unknown' }); });
    return () => { live = false; };
  }, [path, n]);
  return {
    ...st,
    retry: () => { if (path) remember(path, null); setN((x) => x + 1); },
    // The <img>/<video> couldn't load the URL (no connection, or the file is gone).
    failed: () => setSt((o) => ({ url: null, error: o.error ?? 'media' })),
  };
}

/** Every document in a collection, kept current; null until the first answer. */
export function useList<T>(name: string): (T & { id: string })[] | null {
  const [l, setL] = useState<(T & { id: string })[] | null>(null);
  useEffect(() => onSnapshot(collection(db, name), (s) => setL(s.docs.map((d) => ({ ...(d.data() as T), id: d.id }))), () => setL(null)), [name]);
  return l;
}
export type Person = PersonInfo & { id: string };
/** The people the home PC knows, and everyone's color. */
export function usePeople() {
  const all = useList<PersonInfo>('people');
  return useMemo(() => { const people = (all ?? []).filter((p) => !p.gone); return { loaded: !!all, people, colors: colorsOf(people) }; }, [all]);
}

/** Re-renders every `ms` (and when the app comes back to the front) so "x min ago", today and the offline check stay current. */
export function useNow(ms = 30_000) {
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), ms);
    // iOS pauses timers in the background: catch up the moment the app is visible again.
    const vis = () => { if (!document.hidden) setNow(Date.now()); };
    document.addEventListener('visibilitychange', vis);
    return () => { clearInterval(t); document.removeEventListener('visibilitychange', vis); };
  }, [ms]);
  return now;
}

export function useStorageStatus() {
  const [s, setS] = useState<StorageStatus | null>(null);
  useEffect(() => onSnapshot(doc(db, 'status', 'storage'), (d) => setS(d.exists() ? (d.data() as StorageStatus) : null), () => setS(null)), []);
  return s;
}

export const fmtBytes = (b: number) => (b >= 1e9 ? `${(b / 1e9).toFixed(1)} GB` : `${Math.round(b / 1e6)} MB`);

export type Mode = 'home' | 'away' | 'disarmed';
export const MODES: { k: Mode; label: string; note: string }[] = [
  { k: 'home', label: 'Home', note: 'Motion is saved but nobody gets a motion alert. Rings and packages still alert.' },
  { k: 'away', label: 'Away', note: 'Every alert, as each phone has them set.' },
  { k: 'disarmed', label: 'Off', note: 'Motion is ignored and not saved. Rings still alert and record.' },
];
/** The household mode (status/mode): Away when the server says nobody has set one; null while unknown (offline, error). */
export function useMode(): [Mode | null, (m: Mode) => Promise<void>] {
  const [m, setM] = useState<Mode | null>(null);
  useEffect(() => onSnapshot(doc(db, 'status', 'mode'), { includeMetadataChanges: true },
    (d) => setM(d.exists() ? ((d.get('mode') as Mode) ?? 'away') : d.metadata.fromCache ? null : 'away'), () => setM(null)), []);
  const set = (mode: Mode) => setDoc(doc(db, 'status', 'mode'), { mode, by: auth.currentUser!.uid, at: Date.now() });
  return [m, set];
}

export interface Snap { id: string; at: number; path: string; camera?: string }
/** Hourly stills for one day, oldest first. */
export function useDaySnaps(start: number, end: number) {
  const [snaps, setSnaps] = useState<Snap[]>([]);
  useEffect(() => {
    setSnaps([]);
    const q = query(collection(db, 'snaps'), where('at', '>=', start), where('at', '<', end), orderBy('at', 'asc'));
    return onSnapshot(q, (s) => setSnaps(s.docs.map((d) => ({ id: d.id, ...(d.data() as Omit<Snap, 'id'>) }))), () => setSnaps([]));
  }, [start, end]);
  return snaps;
}
