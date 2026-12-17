export function median(xs: number[]): number | null {
  if (xs.length === 0) return null;
  const s = xs.slice().sort((a, b) => a - b);
  const n = s.length;
  return n % 2 ? s[(n - 1) / 2] : (s[n / 2 - 1] + s[n / 2]) / 2;
}

/** 14-decimal fixed point (contract prices) → number. */
export const fromP14 = (v: bigint | number) => Number(v) / 1e14;
export const toP14 = (v: number) => BigInt(Math.round(v * 1e6)) * 100_000_000n;

/** 7-decimal token amounts. */
export const UNIT = 10_000_000n;
export const fromUnits = (v: bigint | number) => Number(v) / 1e7;
export const toUnits = (v: number) => BigInt(Math.round(v * 1e7));

export function price(p: number | null, digits = 4) {
  if (p === null || !Number.isFinite(p)) return '—';
  return p.toFixed(digits);
}

export function usd(p: number | null, digits = 4) {
  return p === null ? '—' : `$${price(p, digits)}`;
}

export function amount(v: number | bigint, digits = 2) {
  const n = typeof v === 'bigint' ? fromUnits(v) : v;
  return n.toLocaleString('en-US', { minimumFractionDigits: digits, maximumFractionDigits: digits });
}

export function bps(b: number | null) {
  if (b === null) return '—';
  const s = b > 0 ? '+' : b < 0 ? '−' : '±';
  return `${s}${Math.abs(b).toFixed(1)} bp`;
}

export function ago(sec: number | null) {
  if (sec === null) return '—';
  if (sec < 60) return `${Math.round(sec)}s ago`;
  if (sec < 3600) return `${Math.round(sec / 60)}m ago`;
  if (sec < 86400) return `${(sec / 3600).toFixed(sec < 36000 ? 1 : 0)}h ago`;
  return `${Math.round(sec / 86400)}d ago`;
}

export function duration(sec: number) {
  if (sec <= 0) return 'now';
  if (sec < 60) return `${sec}s`;
  if (sec < 3600) return sec % 60 ? `${Math.floor(sec / 60)}m ${String(sec % 60).padStart(2, '0')}s` : `${sec / 60} min`;
  return `${Math.floor(sec / 3600)}h ${Math.floor((sec % 3600) / 60)}m`;
}

export const short = (a: string, n = 4) => (a.length > 2 * n + 1 ? `${a.slice(0, n)}…${a.slice(-n)}` : a);
