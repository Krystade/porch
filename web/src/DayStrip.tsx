// Part of the day at a time, dragged sideways like any scrolling list and pinched to show more or fewer hours. Visits earlier or later than the hours in view
// peek out beside the bar in their color; tapping there goes to the nearest one.
import { useEffect, useLayoutEffect, useRef, useState, type MouseEvent, type PointerEvent } from 'react';
import { clock, dayPct } from './time';
import { VIEW_H, centered, clampHours, inView, labelStep, nearest, openOn, outside, under, type Span } from './strip';
import type { PorchEvent } from './types';

const PEEK = 3;
/** How far from a mark a finger may land. */
const REACH_PX = 24;
/** Labels this close would run into the picked visit's time, or off the ends of the day. */
const UNDER_PX = 36, EDGE_PX = 21;
const label = (m: number) => { const h = Math.floor(m / 60); return m % 60 ? `${h % 12 || 12}:${m % 60}` : `${h % 12 || 12}${h % 24 < 12 ? 'a' : 'p'}`; };

export function DayStrip({ day, now, events, cur, picked, colorOf, titleOf, onPick }: {
  day: number; /** Null unless this is today. */ now: number | null; events: PorchEvent[] | null; cur: PorchEvent | null; picked: boolean;
  colorOf: (e: PorchEvent) => string; titleOf: (e: PorchEvent) => string; onPick: (e: PorchEvent) => void;
}) {
  const box = useRef<HTMLDivElement>(null);
  const [hours, setHours] = useState(VIEW_H), shown = (hours / 24) * 100;
  const [view, setView] = useState<Span>(() => openOn([], now, null));
  const [width, setWidth] = useState(327);
  const read = (): Span => { const b = box.current!; return { from: (b.scrollLeft / b.scrollWidth) * 100, to: ((b.scrollLeft + b.clientWidth) / b.scrollWidth) * 100 }; };
  const go = (v: Span, smooth: boolean) => { const b = box.current!; b.scrollTo({ left: (v.from / 100) * b.scrollWidth, behavior: smooth ? 'smooth' : 'instant' }); if (!smooth) setView(read()); };
  const open = () => go(openOn((events ?? []).map((e) => e.at), now, picked && cur ? cur.at : null, shown), false);

  // A new day, or its visits arriving, opens the strip afresh; after that it only moves for a visit that's out of view.
  const opened = useRef('');
  const key = `${day} ${!!events}`;
  useLayoutEffect(() => {
    if (opened.current !== key) { opened.current = key; open(); }
    else if (cur && !inView(dayPct(cur.at), read())) go(centered(dayPct(cur.at), shown), true);
  }, [key, cur?.id]);
  // Coming back to the app hours later: a strip that was showing now still does.
  const before = useRef(now);
  useEffect(() => { const was = before.current; before.current = now; if (now != null && was != null && inView(dayPct(was), read()) && !inView(dayPct(now), read())) open(); }, [now]);

  // Two fingers zoom around the moment between them; so does a trackpad pinch, which arrives as a wheel with ctrl held.
  const hoursNow = useRef(hours), spot = useRef<{ pct: number; x: number } | null>(null);
  const settle = () => { const s = spot.current; if (s) go(under(s.pct, s.x, hoursNow.current), false); };
  useLayoutEffect(settle, [hours]);
  useEffect(() => {
    const b = box.current!, across = (x: number) => { const r = b.getBoundingClientRect(); return (x - r.left) / r.width; };
    const moment = (x: number) => { const v = read(); return v.from + x * (v.to - v.from); };
    const zoom = (h: number, pct: number, x: number) => { spot.current = { pct, x }; const to = clampHours(h); if (to === hoursNow.current) settle(); else { hoursNow.current = to; setHours(to); } };
    let pinch: { gap: number; hours: number; pct: number } | null = null;
    const two = (e: TouchEvent) => { const [p, q] = [e.touches[0], e.touches[1]]; return { gap: Math.max(20, Math.hypot(p.clientX - q.clientX, p.clientY - q.clientY)), x: across((p.clientX + q.clientX) / 2) }; };
    const start = (e: TouchEvent) => { if (e.touches.length !== 2) return; e.preventDefault(); const t = two(e); pinch = { gap: t.gap, hours: hoursNow.current, pct: moment(t.x) }; };
    const move = (e: TouchEvent) => { if (!pinch || e.touches.length !== 2) return; if (e.cancelable) e.preventDefault(); const t = two(e); zoom((pinch.hours * pinch.gap) / t.gap, pinch.pct, t.x); };
    const end = (e: TouchEvent) => { if (e.touches.length < 2) pinch = null; };
    const wheel = (e: WheelEvent) => { if (!e.ctrlKey) return; e.preventDefault(); const x = across(e.clientX); zoom(hoursNow.current * Math.exp(e.deltaY / 200), moment(x), x); };
    const size = new ResizeObserver(() => { setWidth(b.clientWidth); setView(read()); });
    size.observe(b);
    // Not through React: its touch and wheel listeners are passive, and the page would zoom instead.
    const own = { passive: false } as const;
    b.addEventListener('touchstart', start, own); b.addEventListener('touchmove', move, own); b.addEventListener('touchend', end); b.addEventListener('touchcancel', end); b.addEventListener('wheel', wheel, own);
    return () => { size.disconnect(); b.removeEventListener('touchstart', start); b.removeEventListener('touchmove', move); b.removeEventListener('touchend', end); b.removeEventListener('touchcancel', end); b.removeEventListener('wheel', wheel); };
  }, []);

  // Fingers scroll it natively; a mouse has to be told.
  const drag = useRef<{ x: number; left: number; moved: boolean } | null>(null);
  const down = (e: PointerEvent) => { drag.current = e.pointerType === 'mouse' && e.button === 0 ? { x: e.clientX, left: box.current!.scrollLeft, moved: false } : null; };
  const move = (e: PointerEvent) => {
    const d = drag.current;
    if (!d || !e.buttons) return;
    if (!d.moved && Math.abs(e.clientX - d.x) < 5) return;
    if (!d.moved) { d.moved = true; box.current!.setPointerCapture(e.pointerId); }
    box.current!.scrollLeft = d.left - (e.clientX - d.x);
  };

  // Marks are thin and can sit minutes apart, so a tap goes to whichever is nearest.
  const tap = (e: MouseEvent) => {
    const r = e.currentTarget.getBoundingClientRect(), hit = nearest(events ?? [], ((e.clientX - r.left) / r.width) * 100, (REACH_PX / r.width) * 100);
    if (e.detail && hit) onPick(hit);
  };
  const sel = cur ? dayPct(cur.at) : null;
  const px = shown / width, step = labelStep(width / hours);   // px: one pixel, in % of the day
  const side = (pct: number) => (pct < EDGE_PX * px ? ' start' : pct > 100 - EDGE_PX * px ? ' end' : '');

  const { before: earlier, after: later } = outside(events ?? [], view);
  const peek = (list: PorchEvent[], where: 'earlier' | 'later') => (
    <button className={`peek ${where}`} disabled={!list.length} data-testid={`peek-${where}`} aria-label={`${list.length} ${where}`} onClick={() => go(centered(dayPct(list[0].at), shown), true)}>
      {list.slice(0, PEEK).map((e) => <i key={e.id} style={{ background: colorOf(e) }} />)}
    </button>
  );
  return (
    <div className="lanerow">
      {peek(earlier, 'earlier')}
      <div className="lane" ref={box} onScroll={() => setView(read())} onPointerDown={down} onPointerMove={move}
        onClickCapture={(e) => { if (drag.current?.moved) { e.stopPropagation(); drag.current = null; } }} data-testid="lane">
        <div className="hoursin" style={{ width: `${(24 / hours) * 100}%` }} onClick={tap}>
          {Array.from({ length: 1440 / step + 1 }, (_, i) => i * step).map((m) => {
            const at = m === 1440 ? 100 : dayPct(new Date(day).setHours(0, m));
            return <span key={m} className={`hr${side(at)}${sel != null && Math.abs(at - sel) < UNDER_PX * px ? ' under' : ''}`} style={{ left: `${at}%` }}>{label(m)}</span>;
          })}
          {now != null && <i className="now" style={{ left: `${dayPct(now)}%` }} />}
          {events?.map((e) => (
            <button key={e.id} className={`tick${cur?.id === e.id ? ' sel' : ''}${inView(dayPct(e.at), view) ? '' : ' out'}`} style={{ left: `${dayPct(e.at)}%`, background: colorOf(e) }}
              aria-label={`${titleOf(e)} at ${clock(e.at)}`} onClick={(c) => { if (!c.detail) onPick(e); }} />
          ))}
          {cur && sel != null && <span className="seltime" style={{ left: `clamp(24px, ${sel}%, calc(100% - 24px))` }} data-testid="lane-time">{clock(cur.at).replace(/ (.)M$/, (_, h) => h.toLowerCase())}</span>}
        </div>
      </div>
      {peek(later, 'later')}
    </div>
  );
}
