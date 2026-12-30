// Part of the day at a time, dragged sideways like any scrolling list. Visits earlier or later than the hours in view
// peek out beside the bar in their color; tapping there goes to the nearest one.
import { useEffect, useLayoutEffect, useRef, useState, type MouseEvent, type PointerEvent } from 'react';
import { clock, dayPct } from './time';
import { VIEW, centered, inView, nearest, openOn, outside, type Span } from './strip';
import type { PorchEvent } from './types';

const HOURS = Array.from({ length: 25 }, (_, h) => h);
const PEEK = 3;
/** How far from a mark a finger may land. */
const REACH_PX = 24;
/** Hour labels this close would run into the picked visit's time. */
const UNDER = (0.65 / 24) * 100, EDGE = (0.4 / 24) * 100;
const side = (pct: number) => (pct < EDGE ? ' start' : pct > 100 - EDGE ? ' end' : '');

export function DayStrip({ day, now, events, cur, picked, colorOf, titleOf, onPick }: {
  day: number; /** Null unless this is today. */ now: number | null; events: PorchEvent[] | null; cur: PorchEvent | null; picked: boolean;
  colorOf: (e: PorchEvent) => string; titleOf: (e: PorchEvent) => string; onPick: (e: PorchEvent) => void;
}) {
  const box = useRef<HTMLDivElement>(null);
  const [view, setView] = useState<Span>(() => openOn([], now, null));
  const read = (): Span => { const b = box.current!, from = (b.scrollLeft / b.scrollWidth) * 100; return { from, to: from + VIEW }; };
  const go = (v: Span, smooth: boolean) => { const b = box.current!; b.scrollTo({ left: (v.from / 100) * b.scrollWidth, behavior: smooth ? 'smooth' : 'instant' }); if (!smooth) setView(read()); };
  const open = () => go(openOn((events ?? []).map((e) => e.at), now, picked && cur ? cur.at : null), false);

  // A new day, or its visits arriving, opens the strip afresh; after that it only moves for a visit that's out of view.
  const opened = useRef('');
  const key = `${day} ${!!events}`;
  useLayoutEffect(() => {
    if (opened.current !== key) { opened.current = key; open(); }
    else if (cur && !inView(dayPct(cur.at), read())) go(centered(dayPct(cur.at)), true);
  }, [key, cur?.id]);
  // Coming back to the app hours later: a strip that was showing now still does.
  const before = useRef(now);
  useEffect(() => { const was = before.current; before.current = now; if (now != null && was != null && inView(dayPct(was), read()) && !inView(dayPct(now), read())) open(); }, [now]);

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

  const { before: earlier, after: later } = outside(events ?? [], view);
  const peek = (list: PorchEvent[], where: 'earlier' | 'later') => (
    <button className={`peek ${where}`} disabled={!list.length} data-testid={`peek-${where}`} aria-label={`${list.length} ${where}`} onClick={() => go(centered(dayPct(list[0].at)), true)}>
      {list.slice(0, PEEK).map((e) => <i key={e.id} style={{ background: colorOf(e) }} />)}
    </button>
  );
  return (
    <div className="lanerow">
      {peek(earlier, 'earlier')}
      <div className="lane" ref={box} onScroll={() => setView(read())} onPointerDown={down} onPointerMove={move}
        onClickCapture={(e) => { if (drag.current?.moved) { e.stopPropagation(); drag.current = null; } }} data-testid="lane">
        <div className="hoursin" style={{ width: `${(100 / VIEW) * 100}%` }} onClick={tap}>
          {HOURS.map((h) => {
            const at = h === 24 ? 100 : dayPct(new Date(day).setHours(h));
            return <span key={h} className={`hr${side(at)}${sel != null && Math.abs(at - sel) < UNDER ? ' under' : ''}`} style={{ left: `${at}%` }}>{`${h % 12 || 12}${h % 24 < 12 ? 'a' : 'p'}`}</span>;
          })}
          {now != null && <i className="now" style={{ left: `${dayPct(now)}%` }} />}
          {events?.map((e) => (
            <button key={e.id} className={`tick${cur?.id === e.id ? ' sel' : ''}${inView(dayPct(e.at), view) ? '' : ' out'}`} style={{ left: `${dayPct(e.at)}%`, background: colorOf(e) }}
              aria-label={`${titleOf(e)} at ${clock(e.at)}`} onClick={(c) => { if (!c.detail) onPick(e); }} />
          ))}
          {cur && sel != null && <span className={`seltime${side(sel)}`} style={{ left: `${sel}%` }} data-testid="lane-time">{clock(cur.at).replace(/ (.)M$/, (_, h) => h.toLowerCase())}</span>}
        </div>
      </div>
      {peek(later, 'later')}
    </div>
  );
}
