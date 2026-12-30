// Mockup B: the selected visit plays at the top, a 24 h strip shows when things happened, the day's list below.
import { useEffect, useMemo, useRef, useState } from 'react';
import { doc, updateDoc } from 'firebase/firestore';
import { auth, db } from './firebase';
import { useDayEvents, useFileUrl, useNow, useStorageStatus, fmtBytes, useOffline, useAfter, type Live, type FileUrl } from './data';
import { followToday, listState, type ListState } from './states';
import { AlertsCard } from './AlertsCard';
import type { Synced } from './push';
import type { AlertsWriter } from './pushsync';
import { clock, dayPct, dayTitle, nextDay, prevDay, startOfDay, weekday, ago } from './time';
import { RECORDER_STALE_MS } from './config';
import type { PorchEvent, RecorderStatus } from './types';
import { Search } from './Search';
import { DoorBar, type DoorCtl } from './DoorControls';
import { useMode, useDaySnaps, type Snap as SnapDoc } from './data';

const kindName = (k: PorchEvent['kind']) => (k === 'ring' ? 'Ring' : 'Motion');
const TAG_NAMES: Record<string, string> = { person: 'Person', package: 'Package', vehicle: 'Vehicle', animal: 'Animal', knock: 'Knock', dog: 'Dog', voices: 'Voices', shouting: 'Shouting', glass: 'Glass breaking' };
/** Sounds heard in the clip, in the order they matter. */
const SOUND_TAGS = ['knock', 'shouting', 'glass', 'dog'];
/** "Sam", "Sam · package", "Person", "Person · package": named faces (Ring Familiar Faces) beat the generic label. */
export const who = (e: PorchEvent) => {
  const t = e.tags ?? [];
  const names = e.names ?? [];
  const parts = names.length ? [names.join(' & ')] : t.includes('person') ? ['Person'] : [];
  for (const k of ['package', 'vehicle', 'animal']) if (t.includes(k)) parts.push(parts.length ? k : TAG_NAMES[k]);
  for (const k of SOUND_TAGS) if (t.includes(k)) parts.push(parts.length ? TAG_NAMES[k].toLowerCase() : TAG_NAMES[k]);
  return parts.length ? parts.join(' · ') : null;
};

export function recorderState(s: RecorderStatus | null, now: number) {
  if (!s) return { online: false, since: null as number | null };
  return { online: now - s.at < RECORDER_STALE_MS, since: s.at };
}

export function Activity({ door, status: st, onLive, uid, alerts, push, onHowToInstall }: {
  door: DoorCtl; status: Live<RecorderStatus>; onLive: () => void; uid: string; alerts: Synced | null; push: AlertsWriter<Synced>; onHowToInstall: () => void;
}) {
  const now = useNow();
  const today = startOfDay(now);
  const [day, setDay] = useState(today);
  // Midnight (or coming back to the app next morning): a view on today moves on to the new today.
  const prevToday = useRef(today);
  useEffect(() => { if (today !== prevToday.current) { const was = prevToday.current; setDay((d) => followToday(d, was, today)); prevToday.current = today; } }, [today]);
  const ev = useDayEvents(day, nextDay(day));
  const events = ev.data;
  const status = st.data;
  const offline = useOffline(ev.fromCache || st.fromCache);
  const list = listState(events, ev.error, ev.fromCache, offline);
  const slow = useAfter(list === 'loading', 10_000);
  const [sel, setSel] = useState<string | null>(() => new URLSearchParams(location.search).get('e'));
  const cur = useMemo(() => events?.find((e) => e.id === sel) ?? events?.[0] ?? null, [events, sel]);
  const rec = recorderState(status, now);
  const cam = status?.cameras?.[0];
  const [searching, setSearching] = useState(false);
  const [mode] = useMode();
  const snaps = useDaySnaps(day, nextDay(day));
  const [still, setStill] = useState<SnapDoc | null>(null);

  // A push opened the app with ?e=<id>: jump to that event's day.
  useEffect(() => {
    const id = new URLSearchParams(location.search).get('e');
    const m = id?.match(/^(\d{4})(\d{2})(\d{2})-(\d{2})(\d{2})(\d{2})/);
    if (m) setDay(startOfDay(Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +m[6])));
  }, []);

  if (searching) return <Search onClose={() => setSearching(false)} onPick={(e) => { setDay(startOfDay(e.at)); setSel(e.id); setSearching(false); window.scrollTo({ top: 0 }); }} />;
  return (
    <div className="activity">
      <div className="top">
        <div className="bar">
          <div>
            <h1>{cam?.name ?? 'Front Door'}</h1>
            <div className="st" data-testid="recorder-state">
              <span className={`dot ${offline || !st.loaded ? 'idle' : rec.online ? 'ok' : 'bad'}`} />
              {offline ? 'No connection' : !st.loaded ? 'Checking…' : rec.online ? `Recorder on${cam?.battery != null ? ` · Battery ${cam.battery}%` : cam?.wired ? ' · Wired' : ''}` : 'Recorder offline'}
              {mode === 'home' && <span className="modechip">Home</span>}
              {mode === 'disarmed' && <span className="modechip">Motion off</span>}
            </div>
          </div>
          <div className="acts">
            <button className="iconbtn" onClick={() => setSearching(true)} aria-label="Search visits" data-testid="search-open">
              <svg viewBox="0 0 20 20" aria-hidden><circle cx="8.5" cy="8.5" r="5.75" fill="none" stroke="currentColor" strokeWidth="2" /><path d="M13 13l4.5 4.5" stroke="currentColor" strokeWidth="2" strokeLinecap="round" /></svg>
            </button>
            <button className="livebtn" onClick={onLive}><i />Live</button>
          </div>
        </div>
        {still ? <Still s={still} onClose={() => setStill(null)} /> : <Player e={cur} state={list} />}
      </div>
      <DoorBar door={door} />
      <AlertsCard uid={uid} alerts={alerts} push={push} onHowToInstall={onHowToInstall} />
      {offline && (
        <div className="offbar" data-testid="offline-bar">
          <span>No connection. Showing visits saved on this phone.</span>
          <button onClick={ev.retry}>Retry</button>
        </div>
      )}
      {/* This phone's own outage isn't the PC's: no red banner while offline, on a load error, or before anything loaded. */}
      {!offline && !st.error && !rec.online && st.loaded && (status || !st.fromCache) && (
        <div className="banner" role="alert">
          <b>{rec.since ? `PC recorder offline since ${clock(rec.since)}${now - rec.since > 86_400_000 ? ` ${weekday(rec.since)}` : ''}.` : 'The PC recorder has never checked in.'}</b>{' '}
          Ring still alerts, but new visits won't be saved until it's back.
        </div>
      )}
      <div className="strip">
        <div className="daynav">
          <button onClick={() => { setDay(prevDay(day)); setSel(null); }}>‹ {weekday(prevDay(day))}</button>
          <span data-testid="day-title">{dayTitle(day, now)}</span>
          <button disabled={day >= today} onClick={() => { setDay(nextDay(day)); setSel(null); }}>{weekday(nextDay(day))} ›</button>
        </div>
        <div className="lane">
          {events?.map((e) => (
            <button key={e.id} className={`tick ${e.kind} ${cur?.id === e.id ? 'sel' : ''}`} style={{ left: `${dayPct(e.at)}%` }}
              aria-label={`${kindName(e.kind)} at ${clock(e.at)}`} onClick={() => { setSel(e.id); setStill(null); }} />
          ))}
          {day === today && <i className="now" style={{ left: `${dayPct(now)}%` }} />}
        </div>
        <div className="hours"><span>12a</span><span>6a</span><span>12p</span><span>6p</span><span>12a</span></div>
      </div>
      {snaps.length > 0 && (
        <div className="snaps" data-testid="snaps">
          <div className="snapslabel">Snapshots · hourly</div>
          <div className="snaprow">
            {snaps.map((s) => <SnapThumb key={s.id} s={s} sel={still?.id === s.id} onClick={() => { setStill(s); window.scrollTo({ top: 0, behavior: 'smooth' }); }} />)}
          </div>
        </div>
      )}
      <div className="list" data-testid="list" data-state={list}>
        {list === 'loading' && <><Skeleton /><Skeleton /><Skeleton />{slow && <Retry msg="Still loading. Check your connection." onRetry={ev.retry} />}</>}
        {list === 'error' && <Retry msg="Couldn't load visits." why={ev.error} onRetry={ev.retry} />}
        {list === 'offline-empty' && <Retry msg="No visits saved on this phone for this day. They'll show when you're back online." onRetry={ev.retry} />}
        {list === 'empty' && <div className="empty">{day === today ? 'Nobody has come by today.' : 'Nobody came by this day.'}</div>}
        {events?.map((e) => <Row key={e.id} e={e} sel={cur?.id === e.id} onClick={() => { setSel(e.id); setStill(null); window.scrollTo({ top: 0, behavior: 'smooth' }); }} />)}
      </div>
      {cur && <p className="foot">{ago(cur.at, now)} · {cur.kept ? 'kept until someone un-keeps it' : 'oldest clips go first when space runs low'}</p>}
    </div>
  );
}

function SnapThumb({ s, sel, onClick }: { s: SnapDoc; sel: boolean; onClick: () => void }) {
  const f = useFileUrl(s.path);
  return (
    <button className={`sthumb ${sel ? 'sel' : ''}`} onClick={onClick} aria-label={`Snapshot at ${clock(s.at)}`} data-testid="snap-thumb">
      <Pic f={f} />
      <span className="sclock">{clock(s.at).replace(':00', '').replace(' ', '')}</span>
    </button>
  );
}

function Still({ s, onClose }: { s: SnapDoc; onClose: () => void }) {
  const f = useFileUrl(s.path);
  return (
    <div className="player" data-testid="still">
      <Pic f={f} />
      {f.error && <MediaError what="snapshot" onRetry={f.retry} />}
      <span className="ptitle">Snapshot · {clock(s.at)}</span>
      <button className="keep" onClick={onClose} aria-label="Back to the visit">Done</button>
    </div>
  );
}

/** A still or thumbnail: grey while loading, a broken-picture mark when it couldn't load. */
function Pic({ f }: { f: FileUrl }) {
  if (f.error) return <span className="snap broken" data-testid="broken"><svg viewBox="0 0 24 24" aria-label="Couldn't load picture"><rect x="3" y="5" width="18" height="14" rx="2" fill="none" stroke="currentColor" strokeWidth="1.6" /><path d="M3 16l5-5 4 4 3-3 6 6M4 4l16 16" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" /></svg></span>;
  return <span className="snap">{f.url ? <img src={f.url} alt="" onError={f.failed} /> : null}</span>;
}

function Snap({ path }: { path?: string | null }) {
  return <Pic f={useFileUrl(path)} />;
}

function MediaError({ what, onRetry }: { what: 'clip' | 'snapshot'; onRetry: () => void }) {
  return (
    <div className="pover err" role="status" data-testid="media-error">
      <p>Couldn't load this {what}.</p>
      <button className="btn small" onClick={onRetry}>Retry</button>
    </div>
  );
}

function Player({ e, state }: { e: PorchEvent | null; state: ListState }) {
  const poster = useFileUrl(e?.snapshot);
  const clip = useFileUrl(e?.status === 'ready' ? e.clip : null);
  if (!e) {
    if (state === 'loading') return <div className="player" data-testid="player-loading"><span className="snap skel-snap"><span className="spin" aria-label="Loading" /></span></div>;
    if (state === 'empty') return <div className="player"><span className="snap empty-snap">No visits yet</span></div>;
    return <div className="player"><span className="snap" /></div>;
  }
  const wantClip = e.status === 'ready' && !!e.clip;
  return (
    <div className="player" data-testid="player">
      {clip.url
        ? <video key={clip.url} src={clip.url} poster={poster.url ?? undefined} controls playsInline preload="metadata" data-testid="clip" onError={clip.failed} />
        : <span className="snap">{poster.url ? <img src={poster.url} alt="" onError={poster.failed} /> : null}</span>}
      {wantClip && !clip.url && !clip.error && <div className="pover" aria-label="Loading clip"><span className="spin" /></div>}
      {wantClip && clip.error && <MediaError what="clip" onRetry={() => { clip.retry(); poster.retry(); }} />}
      <span className="ptitle"><span className={`dot ${e.kind}`} />{kindName(e.kind)} · {clock(e.at)}</span>
      {e.status === 'recording' && <span className="recbadge"><i />Recording — plays when saved</span>}
      {e.status === 'failed' && <span className="recbadge fail">Clip didn't save{e.error ? `: ${e.error}` : ''}</span>}
      {e.status === 'missed' && <span className="recbadge fail">Not saved — the recorder was off</span>}
      {e.status === 'ready' && <KeepButton e={e} />}
      {e.status === 'ready' && clip.url && <ShareButton e={e} url={clip.url} />}
      {e.description && <p className="pdesc" data-testid="desc">{e.description}</p>}
      {e.transcript && <p className="pdesc said" data-testid="transcript">“{e.transcript}”</p>}
    </div>
  );
}

/** Share sheet with the mp4 itself (Messages, Files, Photos via "Save Video"); a plain download where sharing files isn't supported. */
function ShareButton({ e, url }: { e: PorchEvent; url: string }) {
  const [busy, setBusy] = useState(false);
  const name = `porch-${e.id.slice(0, 15)}.mp4`;
  async function share() {
    setBusy(true);
    try {
      const blob = await (await fetch(url)).blob();
      const file = new File([blob], name, { type: 'video/mp4' });
      if (navigator.canShare?.({ files: [file] })) await navigator.share({ files: [file], title: `${kindName(e.kind)} · ${clock(e.at)}` });
      else { const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = name; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 10_000); }
    } catch { /* cancelled */ } finally { setBusy(false); }
  }
  return (
    <button className="share" onClick={share} disabled={busy} aria-label="Share or save this clip" data-testid="share">
      <svg viewBox="0 0 16 18" aria-hidden><path d="M8 11V1.5M4.5 5L8 1.5 11.5 5M3 8H2v8.5h12V8h-1" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" /></svg>
    </button>
  );
}

/** Keep = never auto-deleted. Kept clips share their own 1 GB, so a full shelf says so instead of failing. */
function KeepButton({ e }: { e: PorchEvent }) {
  const st = useStorageStatus();
  const [busy, setBusy] = useState(false);
  const full = !e.kept && !!st && st.keptBytes + (e.bytes ?? 0) > st.keptLimitBytes;
  async function toggle() {
    setBusy(true);
    try {
      await updateDoc(doc(db, 'events', e.id), e.kept ? { kept: false } : { kept: true, keptBy: auth.currentUser!.uid, keptAt: Date.now() });
    } finally { setBusy(false); }
  }
  return (
    <button className={`keep ${e.kept ? 'on' : ''}`} onClick={toggle} disabled={busy || full} data-testid="keep"
      title={full ? `Kept clips are full (${fmtBytes(st!.keptLimitBytes)})` : undefined}>
      <svg viewBox="0 0 14 16" aria-hidden><path d="M2 1.5h10v13l-5-3.6-5 3.6z" fill={e.kept ? 'currentColor' : 'none'} stroke="currentColor" strokeWidth="1.6" strokeLinejoin="round" /></svg>
      {full ? 'Kept is full' : e.kept ? 'Kept' : 'Keep'}
    </button>
  );
}

function Row({ e, sel, onClick }: { e: PorchEvent; sel: boolean; onClick: () => void }) {
  const w = who(e);
  const sub = e.status === 'recording' ? <><span className="spin" />Recording…</>
    : e.status === 'failed' ? <>Clip didn't save</>
    : e.status === 'missed' ? <>Not saved · recorder was off</>
    : <>{fmtDur(e.durationS)}{w ? ` · ${w}` : ''}</>;
  return (
    <button className={`row ${sel ? 'sel' : ''}`} onClick={onClick} data-testid="event-row">
      <span className="th"><Snap path={e.snapshot} /></span>
      <span className="tx">
        <span className="t"><span className={`dot ${e.kind}`} />{kindName(e.kind)}{e.unusual && <span className="unusual">Unusual</span>}{e.kept && <svg className="kept-mark" viewBox="0 0 14 16" aria-label="kept"><path d="M2 1.5h10v13l-5-3.6-5 3.6z" fill="currentColor" /></svg>}<span className="time">{clock(e.at)}</span></span>
        <span className="s">{sub}</span>
      </span>
    </button>
  );
}

export const fmtDur = (s?: number) => (s ? `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}` : '');

function Skeleton() {
  return <div className="row skel" aria-hidden><span className="th"><span className="snap" /></span><span className="tx"><i /><i /></span></div>;
}

function Retry({ msg, why, onRetry }: { msg: string; why?: string | null; onRetry: () => void }) {
  return (
    <div className="empty retry" role="status" data-testid="list-retry">
      <p>{msg}</p>
      {why && why !== 'unavailable' && <p className="why">{why}</p>}
      <button className="btn small" onClick={onRetry}>Retry</button>
    </div>
  );
}
