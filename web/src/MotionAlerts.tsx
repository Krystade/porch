import { useEffect, useRef, useState, type KeyboardEvent, type PointerEvent } from 'react';
import { LINE_MAX, LINE_MIN, NEAR_LINE, type Prefs } from './push';
import { useLatestPicture } from './Live';
import { useFileUrl } from './data';

const CHOICES = [
  { k: 'off', label: 'Off', sub: 'No motion alerts', to: { motion: false } },
  { k: 'near', label: 'Near the door', sub: 'Only when someone comes up to the door', to: { motion: true, nearOnly: true } },
  { k: 'any', label: 'Anything', sub: 'Anything moving, people walking past too', to: { motion: true, nearOnly: false } },
] as const;

/** Motion alerts on this phone: off, near the door, or anything; and how near is near. */
export function MotionAlerts({ p, disabled, onChange }: { p: Prefs; disabled: boolean; onChange: (to: Partial<Prefs>) => void }) {
  const now = !p.motion ? 'off' : p.nearOnly ? 'near' : 'any';
  const [open, setOpen] = useState(false);
  const line = p.nearLine ?? NEAR_LINE;
  return (<>
    <div className={`motion ${disabled ? 'dim' : ''}`}>
      <span className="k">Motion</span><span className="ks" data-testid="motion-note">{CHOICES.find((c) => c.k === now)!.sub}</span>
      <div className="modes" role="radiogroup" aria-label="Motion alerts">
        {CHOICES.map((c) => <button key={c.k} role="radio" aria-checked={now === c.k} className={now === c.k ? 'on' : ''} disabled={disabled} onClick={() => { if (now !== c.k) onChange(c.to); }}>{c.label}</button>)}
      </div>
    </div>
    {now === 'near' && (
      <button className="line distance" aria-expanded={open} onClick={() => setOpen(!open)}>
        <span className="k">Distance</span><span className="v">{nameOf(line)}<i className={`chev ${open ? 'up' : ''}`} /></span>
      </button>
    )}
    {now === 'near' && open && <LinePicker line={line} disabled={disabled} onPick={(nearLine) => onChange({ nearLine })} />}
  </>);
}
const nameOf = (line: number) => Math.abs(line - NEAR_LINE) < 0.005 ? 'Standard' : line > NEAR_LINE ? 'Closer' : 'Farther';
const fit = (v: number) => Math.round(Math.min(LINE_MAX, Math.max(LINE_MIN, v)) * 100) / 100;

/** The door's latest picture with a line on the floor to drag. Saved when let go. */
function LinePicker({ line, disabled, onPick }: { line: number; disabled: boolean; onPick: (line: number) => void }) {
  const [at, show] = useState(line);
  const last = useRef(line);   // a quick drag is let go before its last move is drawn
  const setAt = (v: number) => { last.current = v; show(v); };
  const box = useRef<HTMLDivElement>(null), grab = useRef<number | null>(null);
  const pic = useFileUrl(useLatestPicture()?.path).url;
  useEffect(() => { if (grab.current == null) setAt(line); }, [line]);
  // Opened near the bottom of the screen it would be behind the tab bar.
  useEffect(() => { box.current?.parentElement?.scrollIntoView({ block: 'end' }); }, []);
  const where = (e: PointerEvent) => { const r = box.current!.getBoundingClientRect(); return (e.clientY - r.top) / r.height; };
  const down = (e: PointerEvent<HTMLDivElement>) => { if (disabled) return; e.currentTarget.setPointerCapture(e.pointerId); grab.current = where(e) - at; };
  const move = (e: PointerEvent) => { if (grab.current != null) setAt(fit(where(e) - grab.current)); };
  const up = () => { if (grab.current == null) return; grab.current = null; if (last.current !== line) onPick(last.current); };
  const key = (e: KeyboardEvent) => {
    const by = { ArrowUp: -0.01, ArrowDown: 0.01, PageUp: -0.05, PageDown: 0.05 }[e.key];
    if (!by || disabled) return;
    e.preventDefault(); const to = fit(last.current + by); setAt(to); onPick(to);
  };
  return (
    <div className="linepick">
      <div className="porchpic" ref={box} style={pic ? { backgroundImage: `url("${pic}")` } : undefined}>
        <div className="zone" style={{ top: `${at * 100}%` }} />
        <div className="dragline" role="slider" tabIndex={0} aria-label="How near the door" aria-orientation="vertical" aria-valuemin={LINE_MIN * 100} aria-valuemax={LINE_MAX * 100}
          aria-valuenow={Math.round(at * 100)} aria-valuetext={nameOf(at)} aria-disabled={disabled} style={{ top: `${at * 100}%` }}
          onPointerDown={down} onPointerMove={move} onPointerUp={up} onPointerCancel={() => { grab.current = null; setAt(line); }} onKeyDown={key}><i /></div>
      </div>
      <div className="linenote"><span>Drag the line. You're alerted when someone's feet cross it, or a parcel is left.</span>
        {line !== NEAR_LINE && <button className="inline-link" disabled={disabled} onClick={() => onPick(NEAR_LINE)}>Reset</button>}</div>
    </div>
  );
}
