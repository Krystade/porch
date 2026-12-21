// Video search (Ring Pro parity): text over Ring's descriptions, Familiar Faces names and labels, last 30 days.
import { useEffect, useMemo, useRef, useState } from 'react';
import { collection, getDocs, orderBy, query, where } from 'firebase/firestore';
import { db } from './firebase';
import { useFileUrl } from './data';
import { clock, startOfDay, weekday } from './time';
import type { PorchEvent } from './types';

const CHIPS = [
  { k: 'ring', label: 'Rings', test: (e: PorchEvent) => e.kind === 'ring' },
  { k: 'person', label: 'People', test: (e: PorchEvent) => (e.tags ?? []).includes('person') || !!e.names?.length },
  { k: 'package', label: 'Packages', test: (e: PorchEvent) => (e.tags ?? []).includes('package') },
  { k: 'knock', label: 'Knocks', test: (e: PorchEvent) => (e.tags ?? []).includes('knock') },
  { k: 'kept', label: 'Kept', test: (e: PorchEvent) => !!e.kept },
] as const;

/** Everything a visit can be found by, lower-cased. */
export const haystack = (e: PorchEvent) =>
  [e.kind === 'ring' ? 'ring rang doorbell' : 'motion', ...(e.tags ?? []), ...(e.tags ?? []).map((t) => (t === 'glass' ? 'glass breaking' : t)), ...(e.names ?? []), e.description ?? '', e.transcript ?? '', e.camera].join(' ').toLowerCase();

export function matches(e: PorchEvent, q: string, chip: string | null) {
  const c = CHIPS.find((x) => x.k === chip);
  if (c && !c.test(e)) return false;
  const words = q.toLowerCase().split(/\s+/).filter(Boolean);
  const h = haystack(e);
  return words.every((w) => h.includes(w));
}

export function Search({ onPick, onClose }: { onPick: (e: PorchEvent) => void; onClose: () => void }) {
  const [all, setAll] = useState<PorchEvent[] | null>(null);
  const [q, setQ] = useState('');
  const [chip, setChip] = useState<string | null>(null);
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => {
    input.current?.focus();
    const since = Date.now() - 30 * 86_400_000;
    getDocs(query(collection(db, 'events'), where('at', '>=', since), orderBy('at', 'desc')))
      .then((s) => setAll(s.docs.map((d) => ({ id: d.id, ...(d.data() as Omit<PorchEvent, 'id'>) }))))
      .catch(() => setAll([]));
  }, []);
  const hits = useMemo(() => (all ?? []).filter((e) => matches(e, q, chip)), [all, q, chip]);
  return (
    <div className="search" role="dialog" aria-label="Search visits">
      <div className="sbar">
        <input ref={input} type="search" placeholder="Search visits — “package”, a name, “dog”…" value={q} onChange={(e) => setQ(e.target.value)} data-testid="search-input" />
        <button className="cancel" onClick={onClose}>Cancel</button>
      </div>
      <div className="chips">
        {CHIPS.map((c) => (
          <button key={c.k} className={chip === c.k ? 'on' : ''} aria-pressed={chip === c.k} onClick={() => setChip(chip === c.k ? null : c.k)}>{c.label}</button>
        ))}
      </div>
      <div className="list">
        {all === null && <div className="empty">Loading…</div>}
        {all && hits.length === 0 && <div className="empty">No visits match in the last 30 days.</div>}
        {hits.map((e) => <Hit key={e.id} e={e} onClick={() => onPick(e)} />)}
      </div>
    </div>
  );
}

function Hit({ e, onClick }: { e: PorchEvent; onClick: () => void }) {
  const url = useFileUrl(e.snapshot);
  const sub = e.description ?? (e.transcript ? `“${e.transcript}”` : null) ?? (e.names?.length ? e.names.join(' & ') : (e.tags ?? []).join(' · ') || (e.kind === 'ring' ? 'Ring' : 'Motion'));
  return (
    <button className="row" onClick={onClick} data-testid="search-hit">
      <span className="th"><span className="snap">{url ? <img src={url} alt="" /> : null}</span></span>
      <span className="tx">
        <span className="t"><span className={`dot ${e.kind}`} />{e.kind === 'ring' ? 'Ring' : 'Motion'}<span className="time">{startOfDay(e.at) === startOfDay(Date.now()) ? 'Today' : weekday(e.at)} {clock(e.at)}</span></span>
        <span className="s clamp">{sub}</span>
      </span>
    </button>
  );
}
