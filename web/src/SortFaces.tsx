// Faces the home PC isn't sure of. Tap some, swipe across a bunch, or hold one and drag it; then the person they belong to. The PC does the
// rest a few seconds later, so everything here can be undone until then.
import { useEffect, useMemo, useRef, useState, type CSSProperties, type PointerEvent as Press } from 'react';
import { doc, writeBatch } from 'firebase/firestore';
import { db } from './firebase';
import { useFileUrl, type Person } from './data';
import { NOBODY } from './colors';
import { clock, startOfDay, weekday } from './time';

export interface FaceTile { id: string; at: number; event: string; pic: string; guess: string | null; /** how alike they are to the guess; older faces may have none */ score?: number | null; /** strangers who look alike share a number */ no?: number | null; n: number; to?: string | null }
/** The PC acts after 12 s (recorder/src/people-book.ts, UNDO_MS). */
const UNDO_MS = 8_000;
const HOLD_MS = 250;
/** Faces the PC has a guess for come first, by person, the likeliest at the top. Strangers who look alike
 * come next, as Person 1, Person 2; the rest are newest first. */
export function sections(faces: FaceTile[], people: Person[]) {
  const left = faces.filter((f) => f.to == null).sort((a, b) => b.at - a.at);
  const known = (f: FaceTile) => people.some((p) => p.id === f.guess);
  const rest = left.filter((f) => !known(f)), nos = [...new Set(rest.map((f) => f.no).filter((n) => n != null))].sort((a, b) => a - b);
  return [...people.map((p) => ({ id: p.id, title: `Probably ${p.name}`, faces: left.filter((f) => f.guess === p.id).sort((a, b) => (b.score ?? -1) - (a.score ?? -1)) })), ...nos.map((n) => ({ id: `no-${n}`, title: `Person ${n}`, faces: rest.filter((f) => f.no === n) })), { id: '', title: 'No idea', faces: rest.filter((f) => f.no == null) }].filter((s) => s.faces.length);
}
/** What someone is called when you don't know their name: their group's number, or the next free one. */
export function stranger(ids: string[], faces: FaceTile[], people: Person[]): string {
  const taken = people.map((p) => +(p.name?.match(/^person (\d+)$/i)?.[1] ?? 0)), nos = new Set(faces.filter((f) => ids.includes(f.id)).map((f) => f.no ?? 0)), [no] = nos;
  return `Person ${nos.size === 1 && no && !taken.includes(no) ? no : Math.max(0, ...taken, ...faces.map((f) => f.no ?? 0)) + 1}`;
}

/** A swipe from one face to another takes everything between them, in reading order, and gives it back when it returns.
 * Starting on a selected face unselects instead. */
export function swept(ids: string[], from: string, to: string, before: string[]): string[] {
  const a = ids.indexOf(from), b = ids.indexOf(to);
  if (a < 0 || b < 0) return before;
  const range = ids.slice(Math.min(a, b), Math.max(a, b) + 1);
  return before.includes(from) ? before.filter((id) => !range.includes(id)) : [...new Set([...before, ...range])];
}

export function SortFaces({ faces, people, colors, onClose }: { faces: FaceTile[]; people: Person[]; colors: Map<string, string>; onClose: () => void }) {
  const [sel, setSel] = useState<string[]>([]);
  const [last, setLast] = useState<{ ids: string[]; text: string } | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [naming, setNaming] = useState<string[] | null>(null);
  const [name, setName] = useState('');
  const [drag, setDrag] = useState<{ id: string; x: number; y: number; over: string | null } | null>(null);
  const named = useMemo(() => people.filter((p) => p.name).sort((a, b) => b.visits - a.visits), [people]);
  const list = sections(faces, named), left = list.flatMap((s) => s.faces.map((f) => f.id)), picked = sel.filter((id) => left.includes(id));
  useEffect(() => { if (!last) return; const t = setTimeout(() => setLast(null), UNDO_MS); return () => clearTimeout(t); }, [last]);

  const write = (ids: string[], to: string | null, extra: { name?: string } = {}) => {
    const b = writeBatch(db);
    for (const id of ids) b.update(doc(db, 'faces', id), { to, ...extra });
    setErr(null);
    return b.commit().catch(() => { setLast(null); setErr(to === null ? 'Too late to undo.' : "Couldn't save that. Try again."); });
  };
  const put = (ids: string[], to: string, newName?: string) => {
    if (!ids.length) return;
    void write(ids, to, newName ? { name: newName } : {});
    const n = ids.length === 1 ? '1 picture' : `${ids.length} pictures`;
    setLast({ ids, text: to === 'no' ? `${n} deleted` : `${n} added to ${newName ?? named.find((p) => p.id === to)?.name}` });
    setSel([]); setNaming(null); setName('');
  };
  const drop = (ids: string[], bucket: string) => { if (bucket === 'new') { if (ids.length) setNaming(ids); } else put(ids, bucket); };
  const unnamed = naming ? stranger(naming, faces, named) : '';
  const saveNew = () => { const c = name.trim() || unnamed; if (naming && c) { const p = named.find((x) => x.name!.toLowerCase() === c.toLowerCase()); if (p) put(naming, p.id); else put(naming, 'new', c); } };
  const flip = (id: string) => setSel((s) => (s.includes(id) ? s.filter((x) => x !== id) : [...s, id]));

  // Holding a face picks it up; a quick swipe still scrolls, so the page may only be held still once one is up.
  const hold = useRef<{ t: ReturnType<typeof setTimeout>; x: number; y: number } | null>(null), dragging = useRef(false), moved = useRef(false);
  const page = useRef<HTMLDivElement>(null), dock = useRef<HTMLDivElement>(null);
  // Swiping sideways selects, like in Photos. Near the top or bottom the page scrolls along.
  const sweep = useRef<{ from: string; before: string[]; x: number; y: number; frame: number } | null>(null);
  const sweepOn = () => {
    const s = sweep.current, el = page.current;
    if (!s || !el) return;
    const top = el.querySelector('.navbar')!.getBoundingClientRect().bottom, end = dock.current?.getBoundingClientRect().top ?? innerHeight;
    const past = s.y < top + 40 ? s.y - top - 40 : s.y > end - 40 ? s.y - end + 40 : 0;
    if (past) el.scrollTop += Math.max(-14, Math.min(14, past / 4));
    const tiles = [...el.querySelectorAll<HTMLElement>('[data-face]')], y = Math.max(top + 1, Math.min(end - 1, s.y));
    const x = Math.max(s.x, tiles[0]?.getBoundingClientRect().left ?? 0);
    // The last face at or before the finger, so gaps and headings between rows don't matter.
    const at = tiles.findLast((t) => { const r = t.getBoundingClientRect(); return r.bottom < y || (r.top <= y && r.left <= x); }) ?? tiles[0];
    if (at) { const next = swept(tiles.map((t) => t.dataset.face!), s.from, at.dataset.face!, s.before); setSel((v) => (v.join() === next.join() ? v : next)); }
    s.frame = requestAnimationFrame(sweepOn);
  };
  useEffect(() => {
    const el = page.current!, still = (e: TouchEvent) => { if (dragging.current) e.preventDefault(); };
    el.addEventListener('touchmove', still, { passive: false });
    // A face can disappear under the finger (sorted on another phone): the swipe still has to end.
    const end = () => { if (sweep.current) stop(); };
    addEventListener('pointerup', end); addEventListener('pointercancel', end);
    return () => { end(); el.removeEventListener('touchmove', still); removeEventListener('pointerup', end); removeEventListener('pointercancel', end); };
  }, []);
  const under = (x: number, y: number) => document.elementFromPoint(x, y)?.closest<HTMLElement>('[data-bucket]')?.dataset.bucket ?? null;
  const stop = () => { if (hold.current) clearTimeout(hold.current.t); hold.current = null; dragging.current = false; if (sweep.current) cancelAnimationFrame(sweep.current.frame); sweep.current = null; setDrag(null); };
  const press = (id: string) => ({
    onPointerDown: (e: Press<HTMLElement>) => {
      const { clientX: x, clientY: y, pointerId, currentTarget } = e;
      moved.current = false;
      hold.current = { x, y, t: setTimeout(() => { dragging.current = moved.current = true; currentTarget.setPointerCapture(pointerId); setDrag({ id, x, y, over: null }); }, HOLD_MS) };
    },
    onPointerMove: (e: Press<HTMLElement>) => {
      const h = hold.current;
      if (sweep.current) { sweep.current.x = e.clientX; sweep.current.y = e.clientY; }
      else if (dragging.current) setDrag({ id, x: e.clientX, y: e.clientY, over: under(e.clientX, e.clientY) });
      else if (h && Math.hypot(e.clientX - h.x, e.clientY - h.y) > 8) {
        stop(); moved.current = true;   // no longer a tap
        if (Math.abs(e.clientX - h.x) <= Math.abs(e.clientY - h.y)) return;   // scrolling
        dragging.current = true;
        e.currentTarget.setPointerCapture(e.pointerId);
        sweep.current = { from: id, before: picked, x: e.clientX, y: e.clientY, frame: 0 };
        sweepOn();
      }
    },
    onPointerUp: (e: Press<HTMLElement>) => {
      if (sweep.current) { cancelAnimationFrame(sweep.current.frame); sweep.current.x = e.clientX; sweep.current.y = e.clientY; sweepOn(); }   // a flick can end between two frames
      const to = dragging.current && !sweep.current ? under(e.clientX, e.clientY) : null; stop(); if (to) drop(picked.includes(id) ? picked : [id], to);
    },
    onPointerCancel: stop,
    onClick: () => { if (moved.current) moved.current = false; else flip(id); },
  });
  const bucket = (id: string) => ({ 'data-bucket': id, className: `bucket ${drag?.over === id ? 'over' : ''}`, onClick: () => drop(picked, id), disabled: !picked.length && !drag });
  const lifted = drag && faces.find((f) => f.id === drag.id), count = drag && picked.includes(drag.id) ? picked.length : 1;
  return (
    <div className="sortpage" ref={page} data-testid="sort-faces">
      <div className="navbar"><button onClick={onClose}>‹ Settings</button><h1>Sort faces</h1><span /></div>
      {list.map((s) => {
        const ids = s.faces.map((f) => f.id), all = ids.every((id) => picked.includes(id));
        return (
          <section key={s.id} aria-label={s.title}>
            <div className="ghead"><i style={{ background: colors.get(s.id) ?? NOBODY }} />{s.title}<button onClick={() => setSel(all ? picked.filter((id) => !ids.includes(id)) : [...new Set([...picked, ...ids])])}>{all ? 'Unselect' : 'Select all'}</button></div>
            <div className="facegrid">{s.faces.map((f) => <Tile key={f.id} f={f} on={picked.includes(f.id)} up={drag?.id === f.id} {...press(f.id)} />)}</div>
          </section>
        );
      })}
      {!list.length && <div className="empty">Nothing to sort. Faces the home PC isn't sure of show up here.</div>}
      {lifted && <Lifted f={lifted} x={drag.x} y={drag.y} n={count} />}
      {(last || err) && !naming && <div className="toast" role="status"><span>{err ?? last!.text}</span>{last && !err && <button onClick={() => { void write(last.ids, null); setLast(null); }}>Undo</button>}</div>}
      {(list.length > 0 || naming) && (
        <div ref={dock} className={`dock ${naming ? 'naming' : ''}`}>
          {naming ? (
            <form onSubmit={(e) => { e.preventDefault(); saveNew(); }}>
              <input className="namebox" autoFocus value={name} maxLength={40} placeholder={unnamed} aria-label="Name" autoCapitalize="words" autoComplete="off" enterKeyHint="done" onChange={(e) => setName(e.target.value)} />
              <button type="button" className="btn small" onClick={() => { setNaming(null); setName(''); }}>Cancel</button>
              <button className="btn small primary">Save</button>
            </form>
          ) : (
            <>
              <p>{picked.length ? `${picked.length} selected. Who is it?` : 'Tap or swipe across faces, then pick a person.'}</p>
              <div className="buckets">
                <div className="who">
                  {named.map((p) => <button key={p.id} {...bucket(p.id)} style={{ '--who': colors.get(p.id) } as CSSProperties}><Round path={p.pic} />{p.name}</button>)}
                  <button {...bucket('new')}><span className="plain" aria-hidden>+</span>New</button>
                </div>
                <button {...bucket('no')}><span className="plain" aria-hidden><svg viewBox="0 0 24 24"><path d="M5 7h14M10 7V4.5h4V7M7 7l1 13h8l1-13" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" /></svg></span>Delete</button>
              </div>
            </>
          )}
        </div>
      )}
    </div>
  );
}

function Tile({ f, on, up, ...press }: { f: FaceTile; on: boolean; up: boolean } & Record<string, unknown>) {
  const u = useFileUrl(f.pic);
  return (
    <button {...press} data-face={f.id} className={`ftile ${on ? 'on' : ''} ${up ? 'up' : ''}`} aria-pressed={on} aria-label={`Face from ${startOfDay(f.at) === startOfDay(Date.now()) ? 'today' : weekday(f.at)} ${clock(f.at)}`} data-testid="face"
      style={u.url ? { backgroundImage: `url("${u.url}")` } : undefined}>{on && <span className="ok" aria-hidden>✓</span>}</button>
  );
}
function Lifted({ f, x, y, n }: { f: FaceTile; x: number; y: number; n: number }) {
  const u = useFileUrl(f.pic);
  return <div className="lifted" style={{ left: x, top: y, backgroundImage: u.url ? `url("${u.url}")` : undefined }} aria-hidden>{n > 1 && <b>{n}</b>}</div>;
}
/** The first picture of someone's strip. */
function Round({ path }: { path: string | null }) {
  const u = useFileUrl(path);
  return <span className="round" style={u.url ? { backgroundImage: `url("${u.url}")` } : undefined} aria-hidden />;
}
