import { useEffect, useRef } from 'react';

const reduced = () => typeof window !== 'undefined' && !!window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;

type Props = {
  /** Height of the box the string can swing in, in px. The wire rests in the middle. */
  room?: number;
  /** Pluck a little when the page scrolls. */
  scrollPluck?: boolean;
  /** Pluck once when it appears. */
  pluckOnMount?: boolean;
  className?: string;
  /** Changes to this value pluck the wire (e.g. a new price). */
  pulse?: unknown;
  /** How hard a pulse plucks. */
  strength?: number;
  /** Whether the pointer can grab and bend it. Off where the line marks a price and must stay straight. */
  touchable?: boolean;
};

/**
 * A stretched string: a one-dimensional wave on N points with fixed ends.
 * The pointer can grab it, scrolling plucks it, and it rings down by itself.
 * It only animates while it has energy, so a still wire costs nothing.
 */
export function Wire({ room = 90, scrollPluck = false, pluckOnMount = false, className = '', pulse, strength = 3, touchable = true }: Props) {
  const svg = useRef<SVGSVGElement>(null);
  const line = useRef<SVGPathElement>(null);
  const glow = useRef<SVGPathElement>(null);
  const api = useRef<{ pluck: (at: number, v: number) => void } | null>(null);

  useEffect(() => {
    const el = svg.current;
    const path = line.current;
    const halo = glow.current;
    if (!el || !path || !halo) return;
    const N = 96;
    const y = new Float32Array(N);
    const v = new Float32Array(N);
    const mid = room / 2;
    let w = el.clientWidth || 800;
    let raf = 0;
    let grab: { x: number; y: number } | null = null;
    const still = reduced();

    const draw = () => {
      let d = `M 0 ${mid.toFixed(2)}`;
      for (let i = 1; i < N; i++) d += ` L ${((i / (N - 1)) * w).toFixed(1)} ${(mid + y[i]).toFixed(2)}`;
      path.setAttribute('d', d);
      halo.setAttribute('d', d);
    };

    const tick = () => {
      let energy = 0;
      for (let s = 0; s < 3; s++) {
        for (let i = 1; i < N - 1; i++) v[i] += 0.45 * (y[i - 1] + y[i + 1] - 2 * y[i]) - 0.012 * v[i];
        if (grab) {
          const gi = (grab.x / w) * (N - 1);
          const target = Math.max(-mid + 4, Math.min(mid - 4, grab.y - mid));
          for (let i = 1; i < N - 1; i++) {
            const f = Math.exp(-((i - gi) ** 2) / 18);
            v[i] += (target - y[i]) * 0.06 * f;
          }
        }
        for (let i = 1; i < N - 1; i++) {
          y[i] += v[i];
          if (y[i] > mid - 2) (y[i] = mid - 2), (v[i] *= -0.3);
          if (y[i] < -mid + 2) (y[i] = -mid + 2), (v[i] *= -0.3);
        }
      }
      for (let i = 1; i < N - 1; i++) energy += Math.abs(y[i]) + Math.abs(v[i]);
      draw();
      if (energy > 0.05 * N || grab) raf = requestAnimationFrame(tick);
      else {
        y.fill(0);
        v.fill(0);
        draw();
        raf = 0;
      }
    };
    const wake = () => {
      if (!raf && !still) raf = requestAnimationFrame(tick);
    };

    const pluck = (at: number, vel: number) => {
      if (still) return;
      const gi = at * (N - 1);
      for (let i = 1; i < N - 1; i++) v[i] += vel * Math.exp(-((i - gi) ** 2) / 30);
      wake();
    };
    api.current = { pluck };

    const ro = new ResizeObserver(() => {
      w = el.clientWidth || w;
      el.setAttribute('viewBox', `0 0 ${w} ${room}`);
      draw();
    });
    ro.observe(el);

    const local = (e: PointerEvent) => {
      const r = el.getBoundingClientRect();
      return { x: e.clientX - r.left, y: e.clientY - r.top, inside: e.clientX >= r.left && e.clientX <= r.right && e.clientY >= r.top && e.clientY <= r.bottom };
    };
    const onMove = (e: PointerEvent) => {
      if (still || !touchable || e.pointerType === 'touch') return;
      const p = local(e);
      if (!p.inside) {
        grab = null; // let go: it snaps back and rings
        return;
      }
      if (!grab && Math.abs(p.y - mid) > 14) return; // touch the string to grab it
      grab = { x: p.x, y: p.y };
      wake();
    };
    const onLeave = () => {
      grab = null;
    };
    let lastY = window.scrollY;
    const onScroll = () => {
      const dy = window.scrollY - lastY;
      lastY = window.scrollY;
      if (Math.abs(dy) > 2) pluck(0.32, Math.max(-2.2, Math.min(2.2, dy * 0.05)));
    };
    const onTap = (e: PointerEvent) => {
      if (!touchable) return;
      const p = local(e);
      if (p.inside) pluck(p.x / w, p.y > mid ? -6 : 6);
    };

    window.addEventListener('pointermove', onMove, { passive: true });
    el.addEventListener('pointerleave', onLeave);
    el.addEventListener('pointerdown', onTap);
    if (scrollPluck) window.addEventListener('scroll', onScroll, { passive: true });
    draw();
    let mountTimer = 0;
    if (pluckOnMount) mountTimer = window.setTimeout(() => pluck(0.62, 7), 900);

    return () => {
      cancelAnimationFrame(raf);
      clearTimeout(mountTimer);
      ro.disconnect();
      window.removeEventListener('pointermove', onMove);
      el.removeEventListener('pointerleave', onLeave);
      el.removeEventListener('pointerdown', onTap);
      window.removeEventListener('scroll', onScroll);
    };
  }, [room, scrollPluck, pluckOnMount, touchable]);

  // a line that marks a price starts still; it rings only when it moves
  const last = useRef<unknown>(touchable ? undefined : pulse);
  useEffect(() => {
    if (!touchable && pulse === last.current) return;
    last.current = pulse;
    if (pulse !== undefined) api.current?.pluck(0.5 + (Math.random() - 0.5) * 0.4, strength);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pulse]);

  return (
    <svg ref={svg} className={`wire-svg ${className}`} height={room} preserveAspectRatio="none" aria-hidden="true">
      <path ref={glow} className="wire-glow" />
      <path ref={line} className="wire-line" />
    </svg>
  );
}
