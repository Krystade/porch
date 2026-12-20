import { useEffect, useState } from 'react';
import { collection, doc, onSnapshot, orderBy, query, where } from 'firebase/firestore';
import { getDownloadURL, ref } from 'firebase/storage';
import { db, storage } from './firebase';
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
