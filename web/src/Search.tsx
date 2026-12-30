// Video search (Ring Pro parity): text over Ring's descriptions, Familiar Faces names and labels, last 30 days.
import { useEffect, useMemo, useRef, useState, type CSSProperties } from 'react';
import { collection, getDocsFromCache, getDocsFromServer, orderBy, query, where, type FirestoreError } from 'firebase/firestore';
import { db } from './firebase';
import { reconnect, useFileUrl } from './data';
import { clock, startOfDay, weekday } from './time';
import { visitColor, whoIn, type Known } from './colors';
import { titleOf } from './visits';
import type { PorchEvent } from './types';

const CHIPS = [
  { k: 'ring', label: 'Rings', test: (e: PorchEvent) => e.kind === 'ring' },
  { k: 'person', label: 'People', test: (e: PorchEvent) => (e.tags ?? []).includes('person') || !!e.names?.length || !!e.people?.length },
  { k: 'package', label: 'Packages', test: (e: PorchEvent) => (e.tags ?? []).includes('package') },
  { k: 'knock', label: 'Knocks', test: (e: PorchEvent) => (e.tags ?? []).includes('knock') },
  { k: 'kept', label: 'Kept', test: (e: PorchEvent) => !!e.kept },
] as const;

/** Everything a visit can be found by, lower-cased. */
export const haystack = (e: PorchEvent, people: Known[] = []) =>
  [e.kind === 'ring' ? 'ring rang doorbell' : 'motion', ...(e.tags ?? []), ...(e.tags ?? []).map((t) => (t === 'glass' ? 'glass breaking' : t)), ...whoIn(e, people).map((w) => w.name), e.description ?? '', e.transcript ?? '', e.camera].join(' ').toLowerCase();

export function matches(e: PorchEvent, q: string, chip: string | null, people: Known[] = []) {
  const c = CHIPS.find((x) => x.k === chip);
  if (c && !c.test(e)) return false;
  const words = q.toLowerCase().split(/\s+/).filter(Boolean);
  const h = haystack(e, people);
  return words.every((w) => h.includes(w));
}

export function Search({ people, colors, onPick, onClose }: { people: Known[]; colors: Map<string, string>; onPick: (e: PorchEvent) => void; onClose: () => void }) {
  const [all, setAll] = useState<PorchEvent[] | null>(null);
  // server: complete · cache: only what this phone has saved (no connection) · failed: neither could be read
  const [source, setSource] = useState<'server' | 'cache' | 'failed' | null>(null);
  const [why, setWhy] = useState<string | null>(null);
  const [n, setN] = useState(0);
  const [q, setQ] = useState('');
  const [chip, setChip] = useState<string | null>(null);
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => { input.current?.focus(); }, []);
  useEffect(() => {
    let live = true;
    setAll(null); setSource(null); setWhy(null);
    const since = Date.now() - 30 * 86_400_000;
    const qq = query(collection(db, 'events'), where('at', '>=', since), orderBy('at', 'desc'));
    const rows = (s: { docs: { id: string; data(): unknown }[] }) => s.docs.map((d) => ({ id: d.id, ...(d.data() as Omit<PorchEvent, 'id'>) }));
    (async () => {
      try {
        if (navigator.onLine === false) throw Object.assign(new Error('offline'), { code: 'unavailable' });
        const s = await getDocsFromServer(qq);
        if (live) { setAll(rows(s)); setSource('server'); }
      } catch (e) {
        const code = (e as FirestoreError).code ?? 'unknown';
        try {
          const s = await getDocsFromCache(qq);
          if (live) { setAll(rows(s)); setSource('cache'); setWhy(code); }
        } catch {
          if (live) { setAll(null); setSource('failed'); setWhy(code); }
        }
      }
    })();
    return () => { live = false; };
  }, [n]);
  const retry = () => { reconnect().finally(() => setN((x) => x + 1)); };
  const hits = useMemo(() => (all ?? []).filter((e) => matches(e, q, chip, people)), [all, q, chip, people]);
  return (
    <div className="search" role="dialog" aria-label="Search visits">
      <div className="sbar">
        <input ref={input} type="search" placeholder="Search visits" value={q} onChange={(e) => setQ(e.target.value)} data-testid="search-input" />
        <button className="cancel" onClick={onClose}>Cancel</button>
      </div>
      <div className="chips">
        {CHIPS.map((c) => (
          <button key={c.k} className={chip === c.k ? 'on' : ''} aria-pressed={chip === c.k} onClick={() => setChip(chip === c.k ? null : c.k)}>{c.label}</button>
        ))}
      </div>
      <div className="list cards">
        {source === 'cache' && (
          <div className="offbar" role="status" data-testid="search-cached">
            <span>{why === 'unavailable' ? 'No connection. ' : "Couldn't reach Porch. "}Showing visits saved on this phone.</span>
            <button onClick={retry}>Retry</button>
          </div>
        )}
        {source === null && <div className="empty">Searching…</div>}
        {source === 'failed' && (
          <div className="empty retry" role="status" data-testid="search-failed">
            <p>{why === 'unavailable' ? "Can't search right now. No connection." : "Couldn't search visits."}</p>
            {why && why !== 'unavailable' && <p className="why">{why}</p>}
            <button className="btn small" onClick={retry}>Retry</button>
          </div>
        )}
        {all && hits.length === 0 && <div className="empty">{source === 'cache' ? 'No saved visits match.' : 'No visits match in the last 30 days.'}</div>}
        {hits.map((e) => <Hit key={e.id} e={e} people={people} color={visitColor(whoIn(e, people), colors)} onClick={() => onPick(e)} />)}
      </div>
    </div>
  );
}

function Hit({ e, people, color, onClick }: { e: PorchEvent; people: Known[]; color: string; onClick: () => void }) {
  const { url, error } = useFileUrl(e.snapshot);
  const { title, known, more } = titleOf(e, people);
  const sub = e.description ?? (e.transcript ? `“${e.transcript}”` : null) ?? more.join(' · ');

  return (
    <button className="vcard" style={{ '--who': color } as CSSProperties} onClick={onClick} data-testid="search-hit">
      <span className="th"><span className={`snap ${error ? 'broken' : ''}`}>{url ? <img src={url} alt="" /> : null}</span></span>
      <span className="tx">
        <span className="t"><span className={`nm ${known ? 'known' : ''}`}>{title}</span><span className="time">{startOfDay(e.at) === startOfDay(Date.now()) ? 'Today' : weekday(e.at)} {clock(e.at)}</span></span>
        <span className="s clamp">{sub}</span>
      </span>
    </button>
  );
}
