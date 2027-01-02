// Settings: access times (when someone's face alone opens the door) and the people the home PC has seen at the door.
import { useState, type ReactNode } from 'react';
import { addDoc, collection, deleteDoc, doc, setDoc, updateDoc } from 'firebase/firestore';
import { db } from './firebase';
import { useFileUrl, useList, usePeople, type Person } from './data';
import { COLOR_NAMES, PALETTE } from './colors';
import { SortFaces, toCheck, type FaceTile, type Picture } from './SortFaces';
import { ago } from './time';
import { accessProblem, fromInput, timeText, toInput, waitingFor, type AccessTime } from './access';

type Time = AccessTime & { id: string };

export function AccessSettings({ now }: { now: number }) {
  const faces = useList<FaceTile>('faces') ?? [], unsorted = faces.filter((f) => f.to == null).length;
  const pictures = useList<Picture>('pictures') ?? [], check = toCheck(pictures).length;
  const [sorting, setSorting] = useState<{ start?: string } | null>(null);
  const { loaded, people: all, colors } = usePeople(), times = useList<AccessTime>('access');
  const [edit, setEdit] = useState<Time | 'new' | null>(null);
  const [who, setWho] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  if (!loaded || !times) return null;
  // Anyone without a name waits under Sort faces.
  const people = all.filter((p) => p.name).sort((a, b) => a.name!.localeCompare(b.name!));
  const names = (a: AccessTime) => people.filter((p) => a.people.includes(p.id)).map((p) => p.name).join(', ') || 'Nobody yet';
  const person = people.find((p) => p.id === who);
  const save = (f: Promise<unknown>) => { setErr(null); f.catch(() => setErr("Couldn't save that. Try again.")); };
  return (
    <>
      <div className="glabel">Access times</div>
      <div className="group" data-testid="access">
        {[...times].sort((a, b) => a.id.localeCompare(b.id)).map((t) => (
          <div className="line" key={t.id}>
            <button className="grow" onClick={() => setEdit(t)}><span className="k">{timeText(t)}</span><span className="ks">{names(t)}</span></button>
            <button role="switch" aria-checked={t.on} aria-label={timeText(t)} className={`sw ${t.on ? 'on' : ''}`} onClick={() => save(updateDoc(doc(db, 'access', t.id), { on: !t.on }))}><i /></button>
          </div>
        ))}
        <button className="row-btn tint" onClick={() => setEdit('new')}>Add a time</button>
      </div>
      <p className="note">{times.length ? 'Their face opens the door during these times. Outside them it never does.' : 'Let someone in by their face at set times, such as Mondays 6:30 to 10 PM.'}</p>
      <div className="glabel">People at the door</div>
      <div className="group" data-testid="people">
        <button className="line" onClick={() => setSorting({})}>
          <span className="grow"><span className="k">Sort faces</span><span className="ks">{unsorted ? `${unsorted} the home PC isn't sure about${check ? `, ${check} to check` : ''}` : check ? `${check} sorted ${check === 1 ? 'picture' : 'pictures'} to check` : 'Nothing to sort. See or fix what was sorted.'}</span></span>
          <span className="chev side" aria-hidden />
        </button>
        {people.map((p) => (
          <button className="line" key={p.id} onClick={() => setWho(p.id)}>
            <Face path={p.pic} color={colors.get(p.id)} />
            <span className="grow"><span className="k">{p.name}</span>
              <span className={`ks ${p.mixed ? 'warn' : ''}`}>{waitingFor(p) ?? 'Ready for access times'} · seen {ago(p.lastAt, now)}</span></span>
            <span className="chev side" aria-hidden />
          </button>
        ))}
      </div>
      <p className="note">The home PC learns faces by itself and asks about the rest under Sort faces. Faces nobody sorts are deleted after 30 days. A name alone never opens the door.</p>
      {sorting && <SortFaces faces={faces} pictures={pictures} people={people} colors={colors} start={sorting.start} onClose={() => setSorting(null)} />}
      {err && <p className="note err" role="status">{err}</p>}
      {edit && <TimeSheet t={edit === 'new' ? null : edit} people={people} save={save} onClose={() => setEdit(null)} />}
      {person && <PersonSheet p={person} color={colors.get(person.id)} names={people.filter((p) => p.id !== person.id).map((p) => p.name!)} save={save} onPictures={pictures.some((x) => x.person === person.id) ? () => { setWho(null); setSorting({ start: person.id }); } : undefined} onClose={() => setWho(null)} />}
    </>
  );
}

function Face({ path, color }: { path: string | null; color?: string }) {
  const f = useFileUrl(path);
  return <span className="face" style={{ backgroundImage: f.url ? `url("${f.url}")` : undefined, boxShadow: color ? `0 0 0 2px var(--card), 0 0 0 4px ${color}` : undefined }} aria-hidden />;
}
function Sheet({ title, id, onClose, children }: { title: string; id: string; onClose: () => void; children: ReactNode }) {
  return (
    <div className="scrim" onClick={onClose}>
      <div className="sheet tall" role="dialog" aria-modal="true" aria-label={title} data-testid={id} onClick={(e) => e.stopPropagation()}>
        <div className="grab" aria-hidden />
        <h2>{title}</h2>
        {children}
      </div>
    </div>
  );
}

function TimeSheet({ t, people, save, onClose }: { t: Time | null; people: Person[]; save: (f: Promise<unknown>) => void; onClose: () => void }) {
  const [a, setA] = useState<AccessTime>(() => t ? { days: t.days, from: t.from, to: t.to, people: t.people, on: t.on } : { days: [], from: 1110, to: 1320, people: [], on: true });
  const [why, setWhy] = useState<string | null>(null);
  const flip = <T,>(l: T[], x: T) => (l.includes(x) ? l.filter((y) => y !== x) : [...l, x]);
  const done = () => {
    const clean = { ...a, people: a.people.filter((id) => people.some((p) => p.id === id)) }, no = accessProblem(clean);
    if (no) { setWhy(no); return; }
    save(t ? setDoc(doc(db, 'access', t.id), clean) : addDoc(collection(db, 'access'), clean));
    onClose();
  };
  const field = (label: string, k: 'from' | 'to') => (
    <label className="f"><span>{label}</span><input type="time" className="pill" value={toInput(a[k])} onChange={(e) => { const m = fromInput(e.target.value); if (m != null) setA({ ...a, [k]: m }); }} /></label>
  );
  return (
    <Sheet title="Access time" id="time-sheet" onClose={onClose}>
      <div className="days">
        {['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'].map((d, i) => (
          <button key={d} aria-label={d} aria-pressed={a.days.includes(i)} className={a.days.includes(i) ? 'on' : ''} onClick={() => setA({ ...a, days: flip(a.days, i) })}>{d[0]}</button>
        ))}
      </div>
      <div>{field('From', 'from')}{field('To', 'to')}</div>
      <div className="sh">Who</div>
      <div>
        {people.map((p) => {
          const no = waitingFor(p), on = a.people.includes(p.id);
          return (
            <button key={p.id} className="f" role="checkbox" aria-checked={on} disabled={!!no && !on} onClick={() => setA({ ...a, people: flip(a.people, p.id) })}>
              <span>{p.name}{no && <small className="warn">{no}</small>}</span>{on && <span className="ck" aria-hidden>✓</span>}
            </button>
          );
        })}
        {!people.length && <p className="lead">Name someone under People at the door first.</p>}
      </div>
      {why && <p className="msg" role="status">{why}</p>}
      <button className="btn primary" onClick={done}>Save</button>
      {t && <button className="link danger" onClick={() => { save(deleteDoc(doc(db, 'access', t.id))); onClose(); }}>Delete this time</button>}
    </Sheet>
  );
}

function PersonSheet({ p, color, names, save, onPictures, onClose }: { p: Person; color?: string; names: string[]; save: (f: Promise<unknown>) => void; onPictures?: () => void; onClose: () => void }) {
  const [name, setName] = useState(p.name ?? '');
  const [sure, setSure] = useState(false);
  const f = useFileUrl(p.pic);
  const set = (n: string) => { const c = n.trim(); if (c && c !== p.name) save(updateDoc(doc(db, 'people', p.id), { name: c })); onClose(); };
  const same = names.find((n) => n.toLowerCase() === name.trim().toLowerCase());
  return (
    <Sheet title={p.name!} id="person-sheet" onClose={onClose}>
      <div className="faces">{f.url && <img src={f.url} alt="Pictures from the doorbell" onError={f.failed} />}</div>
      {onPictures && <button className="link" onClick={onPictures}>See and fix their pictures</button>}
      <input className="namebox" value={name} maxLength={40} placeholder="Name" aria-label="Name" autoCapitalize="words" autoComplete="off" enterKeyHint="done" onChange={(e) => setName(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter') set(name); }} />
      {same && <p className="lead">These pictures will be added to {same}. Check that every one is them.</p>}
      <div className="swatches" role="radiogroup" aria-label="Color">
        {PALETTE.map((c, i) => <button key={c} role="radio" aria-checked={c === color} aria-label={COLOR_NAMES[i]} style={{ background: c }} className={c === color ? 'on' : ''} onClick={() => save(updateDoc(doc(db, 'people', p.id), { color: c }))} />)}
      </div>
      <button className="btn primary" disabled={!name.trim()} onClick={() => set(name)}>Save</button>
      <button className="link danger" onClick={() => { if (!sure) { setSure(true); return; } save(updateDoc(doc(db, 'people', p.id), { gone: true })); onClose(); }}>{sure ? 'Tap again to delete their pictures' : 'Remove this person'}</button>
    </Sheet>
  );
}
