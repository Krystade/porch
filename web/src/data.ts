import { useEffect, useState } from 'react';
import { collection, doc, onSnapshot, orderBy, query, setDoc, where } from 'firebase/firestore';
import { getDownloadURL, ref } from 'firebase/storage';
import { auth, db, storage } from './firebase';
import type { PorchEvent, RecorderStatus, StorageStatus } from './types';

export function useDayEvents(start: number, end: number) {
  const [events, setEvents] = useState<PorchEvent[] | null>(null);
  useEffect(() => {
    setEvents(null);
    const q = query(collection(db, 'events'), where('at', '>=', start), where('at', '<', end), orderBy('at', 'desc'));
    return onSnapshot(q, (s) => setEvents(s.docs.map((d) => ({ id: d.id, ...(d.data() as Omit<PorchEvent, 'id'>) }))), () => setEvents([]));
  }, [start, end]);
  return events;
}

export function useRecorderStatus() {
  const [s, setS] = useState<RecorderStatus | null>(null);
  useEffect(() => onSnapshot(doc(db, 'status', 'recorder'), (d) => setS(d.exists() ? (d.data() as RecorderStatus) : null), () => setS(null)), []);
  return s;
}

const urls = new Map<string, Promise<string | null>>();
/** Download URL for a Storage path, cached for the session. */
export function useFileUrl(path?: string | null) {
  const [url, setUrl] = useState<string | null>(null);
  useEffect(() => {
    setUrl(null);
    if (!path) return;
    let live = true;
    if (!urls.has(path)) urls.set(path, getDownloadURL(ref(storage, path)).catch(() => { urls.delete(path); return null; }));
    urls.get(path)!.then((u) => { if (live) setUrl(u); });
    return () => { live = false; };
  }, [path]);
  return url;
}

/** Re-renders every `ms` so "x min ago" and the recorder-offline check stay current. */
export function useNow(ms = 30_000) {
  const [now, setNow] = useState(Date.now());
  useEffect(() => { const t = setInterval(() => setNow(Date.now()), ms); return () => clearInterval(t); }, [ms]);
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
/** The household mode (status/mode); Away when nobody has set one. */
export function useMode(): [Mode | null, (m: Mode) => Promise<void>] {
  const [m, setM] = useState<Mode | null>(null);
  useEffect(() => onSnapshot(doc(db, 'status', 'mode'), (d) => setM((d.get('mode') as Mode) ?? 'away'), () => setM('away')), []);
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
