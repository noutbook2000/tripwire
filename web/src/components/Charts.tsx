export function Sparkline({ points, color }: { points: { t: number; p: number }[]; color: string }) {
  const W = 150;
  const H = 34;
  if (points.length < 2) return <svg className="spark" viewBox={`0 0 ${W} ${H}`} aria-hidden="true" />;
  const ps = points.map((x) => x.p);
  const lo = Math.min(...ps, 0.9995);
  const hi = Math.max(...ps, 1.0005);
  const t0 = points[0].t;
  const t1 = points[points.length - 1].t;
  const x = (t: number) => 2 + ((t - t0) / Math.max(1, t1 - t0)) * (W - 4);
  const y = (p: number) => 3 + (1 - (p - lo) / (hi - lo)) * (H - 6);
  return (
    <svg className="spark" viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" aria-hidden="true">
      <line x1={0} x2={W} y1={y(1)} y2={y(1)} stroke="var(--line)" strokeDasharray="2 3" />
      <path
        d={points.map((pt, i) => `${i ? 'L' : 'M'} ${x(pt.t).toFixed(1)} ${y(pt.p).toFixed(1)}`).join(' ')}
        fill="none"
        stroke={color}
        strokeWidth={1.5}
        vectorEffect="non-scaling-stroke"
      />
    </svg>
  );
}
