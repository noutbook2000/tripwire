// The room both app pages draw the price in: a scale from $1.02 down to $0.86, the $1 peg,
// the price Tripwire trusts as a line of its own, its last minutes as a chart, and your line
// as the red wire.

import { useEffect, useRef, useState, type RefObject } from 'react';
import { fromP14 } from '../lib/format';
import type { Health } from '../lib/tripwire';
import { Wire } from './Wire';

export const HI = 1.02;
export const LO = 0.86;
/** Where a price sits in the room, 0 at the top and 1 at the bottom. */
export const fy = (p: number) => (HI - Math.min(HI, Math.max(LO, p))) / (HI - LO);
/** Rounds to the half cent a line or a feed moves by. */
export const snap = (p: number, lo = LO, hi = HI) => Math.round(Math.min(hi, Math.max(lo, p)) * 200) / 200;
/** The lines a holder may draw. */
export const LINE_MIN = 0.9;
export const LINE_MAX = 0.995;

const nowSec = () => Math.floor(Date.now() / 1000);

// ───────── the price as it moves, kept for the chart (this tab only, shared by both pages) ─────────
type Sample = { t: number; p: number | null; ph: string };
type Mark = { t: number; p: number };
export type Trace = { s: Sample[]; m: Mark[] };
const TRACE_KEY = 'tripwire.lab.trace.v1';
const SPAN = 180; // seconds of history on the chart
const KEEP = 900;
const loadTrace = (): Trace => {
  try {
    const v = JSON.parse(sessionStorage.getItem(TRACE_KEY) ?? 'null');
    if (v && Array.isArray(v.s) && Array.isArray(v.m)) return v;
  } catch {
    /* nothing kept */
  }
  return { s: [], m: [] };
};
const keepTrace = (t: Trace) => {
  try {
    sessionStorage.setItem(TRACE_KEY, JSON.stringify(t));
  } catch {
    /* storage full or blocked: the chart just starts over next time */
  }
};

/**
 * One sample per read of the chain (`market` is a fresh object each read), drawn amber while
 * `phase` is 'armed', and a mark where a guard of ours fired (`fires` goes up by one).
 */
export function useTrace(market: Health | null, phase: string, fires: number): Trace {
  const [trace, setTrace] = useState<Trace>(loadTrace);
  const median = market?.ok ? fromP14(market.price) : null;
  useEffect(() => {
    if (!market) return;
    const t = nowSec();
    setTrace((tr) => {
      const next = { s: [...tr.s.filter((x) => x.t > t - KEEP), { t, p: median, ph: phase }], m: tr.m.filter((x) => x.t > t - KEEP) };
      keepTrace(next);
      return next;
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [market]);
  useEffect(() => {
    if (!fires || median === null) return;
    const t = nowSec();
    setTrace((tr) => {
      const next = { ...tr, m: [...tr.m, { t, p: median }] };
      keepTrace(next);
      return next;
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [fires]);
  return trace;
}

// ───────── the pieces ─────────

/** Where a dollar should be. `covered`: a source's knob stands on the words when there is no chart. */
export function Peg({ covered = false }: { covered?: boolean }) {
  return (
    <div className={`f-peg${covered ? ' covered' : ''}`} style={{ top: `${fy(1) * 100}%` }}>
      <span>should be $1</span>
    </div>
  );
}

/** The price Tripwire trusts, as a line of its own. */
export function PriceMark({ market, line, name }: { market: Health | null; line: number; name: string }) {
  if (!market?.ok) return null;
  const p = fromP14(market.price);
  return (
    <div className={`f-price${p < line ? ' below' : ''}`} style={{ top: `${fy(p) * 100}%` }}>
      <span className="f-tag">
        {p.toFixed(3)}
        <em>{name}</em>
      </span>
    </div>
  );
}

/** How the line moves, in the words of the device in hand. */
export const TOUCH = typeof matchMedia !== 'undefined' && matchMedia('(pointer: coarse)').matches;
export const HINT = TOUCH ? 'drag or tap' : 'drag or click';

/**
 * The price scale down the left of the room: a faint rule at every cent, a number every cent,
 * two or five (as the room's height allows), and a short tick at every half cent the line steps by.
 */
export function Scale({ box }: { box: RefObject<HTMLDivElement | null> }) {
  const [h, setH] = useState(0);
  useEffect(() => {
    const el = box.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setH(el.clientHeight));
    ro.observe(el);
    setH(el.clientHeight);
    return () => ro.disconnect();
  }, [box]);
  if (!h) return null;
  const cent = (h * 0.01) / (HI - LO);
  const every = cent >= 24 ? 1 : cent >= 13 ? 2 : 5;
  const rows: React.ReactNode[] = [];
  for (let half = Math.round(LO * 200); half <= Math.round(HI * 200); half++) {
    const p = half / 200;
    const c = half / 2;
    if (half % 2) {
      if (cent >= 30) rows.push(<i key={half} className="sc half" style={{ top: `${fy(p) * 100}%` }} />);
      continue;
    }
    const named = c % every === 0;
    rows.push(
      <i key={half} className={`sc${c % 5 === 0 ? ' major' : ''}`} style={{ top: `${fy(p) * 100}%` }}>
        {named && <span>{p.toFixed(2)}</span>}
      </i>,
    );
  }
  return (
    <div className="f-scale" aria-hidden="true">
      {rows}
    </div>
  );
}

/**
 * Your line. With `onLine` it moves: drag it (it takes hold anywhere near the wire), click or tap
 * anywhere in the room `box` to put it there, or use the arrow keys. Where the pointer is, the price
 * it points at is written next to it.
 */
export function LineWire(props: { box: RefObject<HTMLDivElement | null>; line: number; label: string; onLine?: (v: number) => void }) {
  const { line, onLine } = props;
  const can = !!onLine;
  const [held, setHeld] = useState(false);
  // where the pointer is: across the room (px), the price there, and past which end of the range
  const [aim, setAim] = useState<{ x: number; p: number; edge: '' | 'lowest' | 'highest'; touch: boolean } | null>(null);
  const grip = useRef(0); // how far from the wire the pointer took hold, so the wire doesn't jump to it
  const tap = useRef<{ id: number; y: number } | null>(null);
  const room = () => props.box.current!.getBoundingClientRect();
  const read = (e: React.PointerEvent, offset = 0) => {
    const r = room();
    const raw = HI - ((e.clientY - offset - r.top) / r.height) * (HI - LO);
    const p = snap(raw, LINE_MIN, LINE_MAX);
    const edge: '' | 'lowest' | 'highest' = raw < LINE_MIN - 0.0025 ? 'lowest' : raw > LINE_MAX + 0.0025 ? 'highest' : '';
    setAim({ x: Math.min(Math.max(e.clientX - r.left, 70), r.width - 70), p, edge, touch: e.pointerType !== 'mouse' });
    return p;
  };
  const wireY = () => {
    const r = room();
    return r.top + fy(line) * r.height;
  };
  const hold = (e: React.PointerEvent, from: number) => {
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
    grip.current = from;
    setHeld(true);
    read(e, from);
  };
  const follow = (e: React.PointerEvent) => {
    if ((e.currentTarget as HTMLElement).hasPointerCapture(e.pointerId)) onLine!(read(e, grip.current));
  };
  const letGo = () => {
    setHeld(false);
    setAim(null);
  };
  // the ghost: where a click would put the line, unless that is where it already is
  const ghost = !held && aim && (aim.edge || Math.abs(fy(aim.p) - fy(line)) * (props.box.current?.clientHeight ?? 0) > 6) ? aim : null;
  const said = (p: number, edge: string) => `${p.toFixed(3)}${edge ? ` · ${edge} line` : ''}`;

  return (
    <>
      {can && (
        <div
          className="f-catch"
          aria-hidden="true"
          onPointerDown={(e) => {
            if (e.pointerType === 'mouse') {
              if (e.button !== 0) return;
              onLine!(read(e));
              hold(e, 0);
            } else tap.current = { id: e.pointerId, y: e.clientY }; // a finger may be scrolling the page
          }}
          onPointerMove={(e) => {
            if ((e.currentTarget as HTMLElement).hasPointerCapture(e.pointerId)) follow(e);
            else if (e.pointerType === 'mouse') read(e);
          }}
          onPointerUp={(e) => {
            const t = tap.current;
            tap.current = null;
            if (t && t.id === e.pointerId && Math.abs(e.clientY - t.y) < 10) onLine!(read(e));
            letGo();
          }}
          onPointerCancel={() => {
            tap.current = null;
            letGo();
          }}
          onPointerLeave={() => !held && setAim(null)}
        />
      )}
      {can && ghost && (
        <div className="f-ghost" style={{ top: `${fy(ghost.p) * 100}%` }} aria-hidden="true">
          <span className="f-aim" style={{ left: ghost.x }}>
            {said(ghost.p, ghost.edge)}
          </span>
        </div>
      )}
      {can && held && aim && (
        <div className="f-held" style={{ top: `${fy(line) * 100}%` }} aria-hidden="true">
          <span className={`f-aim${aim.touch ? ' touch' : ''}`} style={{ left: aim.x }}>
            {said(line, aim.edge)}
          </span>
        </div>
      )}
      <div
        className={`f-wire${can ? ' can' : ''}${held ? ' held' : ''}`}
        style={{ top: `${fy(line) * 100}%` }}
        onPointerDown={(e) => can && (e.pointerType !== 'mouse' || e.button === 0) && hold(e, e.clientY - wireY())}
        onPointerMove={(e) => can && follow(e)}
        onPointerUp={letGo}
        onPointerCancel={letGo}
        role={can ? 'slider' : undefined}
        aria-label={can ? 'Your line' : undefined}
        aria-valuemin={can ? LINE_MIN : undefined}
        aria-valuemax={can ? LINE_MAX : undefined}
        aria-valuenow={line}
        tabIndex={can ? 0 : -1}
        onKeyDown={(e) => {
          if (!can) return;
          if (e.key === 'ArrowUp') onLine!(snap(line + 0.005, LINE_MIN, LINE_MAX));
          else if (e.key === 'ArrowDown') onLine!(snap(line - 0.005, LINE_MIN, LINE_MAX));
          else return;
          e.preventDefault();
        }}
      >
        <Wire room={64} pulse={line} touchable={false} />
        <span className="wire-tag f-tag">
          {line.toFixed(3)}
          <em>
            {props.label}
            {can && <span className="wire-hint"> · {HINT}</span>}
          </em>
        </span>
      </div>
    </>
  );
}

/** How far a line sits under the price now, in words, or null when it is not under it. */
export function under(line: number, price: number | null) {
  if (price === null || price <= line) return null;
  return `${((1 - line / price) * 100).toFixed(1)}% under`;
}

// ───────── the chart: the price Tripwire trusts, over the last minutes ─────────

export function PriceTrace({ trace, now, median, line }: { trace: Trace; now: number; median: number | null; line: number }) {
  const X = (t: number) => Math.max(0, 100 - ((now - t) / SPAN) * 100);
  const Y = (p: number) => fy(p) * 100;
  const s = trace.s;
  const inside = s.findIndex((x) => now - x.t <= SPAN);
  // the last sample before the window starts the line at the left edge
  const seen = inside === -1 ? s.slice(-1) : s.slice(Math.max(0, inside - 1));

  // steps, not slopes: a feed jumps when its new price lands
  const d = { line: '', armed: '' };
  seen.forEach((a, i) => {
    if (a.p === null) return;
    const b = seen[i + 1];
    let seg = `M${X(a.t)} ${Y(a.p)}H${b ? X(b.t) : 100}`;
    if (b && b.p !== null) seg += `V${Y(b.p)}`;
    d[a.ph === 'armed' ? 'armed' : 'line'] += seg;
  });
  const lead = seen[0];
  const before = lead && lead.p !== null && X(lead.t) > 0 ? `M0 ${Y(lead.p)}H${X(lead.t)}` : '';
  const marks = trace.m.filter((m) => now - m.t <= SPAN);

  return (
    <div className="f-trace" aria-hidden="true">
      <svg viewBox="0 0 100 100" preserveAspectRatio="none">
        {before && <path className="tr-before" d={before} />}
        {d.line && <path className="tr-line" d={d.line} />}
        {d.armed && <path className="tr-armed" d={d.armed} />}
      </svg>
      {marks.map((m, i) => (
        <span key={m.t} className="tr-fire" style={{ left: `${X(m.t)}%`, top: `${Y(m.p)}%` }}>
          {/* a guard that sells in parts leaves several marks close together: name the last one only */}
          {(!marks[i + 1] || X(marks[i + 1].t) - X(m.t) > 40) && <em>swapped to SAFE</em>}
        </span>
      ))}
      {median !== null && <i className={`tr-pen${median < line ? ' below' : ''}`} style={{ top: `${Y(median)}%` }} />}
      <span className="tr-name">Last 3 minutes</span>
    </div>
  );
}
