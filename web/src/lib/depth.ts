// How much of a stablecoin Stellar's pools would take right now (mainnet, read-only).
//
// A guard sells only what a pool takes at the oracle price minus its slippage limit, and leaves the
// rest for later, so what it can save at once depends on the pools. This reads the deepest pools
// between the coins the monitor watches and works out the largest swap each takes within a limit,
// with the pools' own formulas (Curve's for the stable pools, x·y = k for the others).
import { mainnet } from './mainnet';

export type Venue = 'Aquarius' | 'Soroswap';

type PoolSpec = {
  venue: Venue;
  id: string;
  coins: [string, string];
  /** Swap fee, as a fraction. */
  fee: number;
  stable?: boolean;
};

/**
 * The pools with real money in them, out of all 388 on Aquarius and all pairs of these coins on
 * Soroswap (checked in December 2026). USDe has none.
 */
const POOLS: PoolSpec[] = [
  { venue: 'Aquarius', id: 'CDMH535JSD224YXPET3B4SJOLXTQQ24GRSCWACGYBKSH2DKFJYWI7SUW', coins: ['PYUSD', 'USDC'], fee: 0.001, stable: true },
  { venue: 'Aquarius', id: 'CAU6D6VOQZ7RS76PIP7JJQR7O66WBIEPDMBVMYPJTVDU6KF67WJ65DXA', coins: ['USDT0', 'USDC'], fee: 0.0001, stable: true },
  { venue: 'Aquarius', id: 'CB37QM6EHVBDDNK7MAVQESV7WPLKV6G36TR7MHAOYWPZXLPQUWSDOK4E', coins: ['USDC', 'EURC'], fee: 0.003 },
  { venue: 'Soroswap', id: 'CC7CDFY2VGDODJ7WPO3JIK2MXLOAXL4LRQCC43UJDBAIJ4SVFO3HNPOC', coins: ['USDC', 'EURC'], fee: 0.003 },
];

export type Pool = PoolSpec & { reserves: [number, number]; a: number };

/** The pools as they are now. A pool that can't be read is left out; none at all is an error. */
export async function loadPools(): Promise<Pool[]> {
  const read = await Promise.all(
    POOLS.map(async (p): Promise<Pool | null> => {
      try {
        const [r, a] = await Promise.all([
          mainnet.read<bigint[]>(p.id, 'get_reserves'),
          p.stable ? mainnet.read<bigint>(p.id, 'a') : 0n,
        ]);
        return { ...p, reserves: [Number(r[0]) / 1e7, Number(r[1]) / 1e7], a: Number(a) };
      } catch {
        return null;
      }
    }),
  );
  const pools = read.filter((p) => p !== null);
  if (!pools.length) throw new Error('No pool answered');
  return pools;
}

/** Curve's invariant for two coins. */
function invariant(x: number, y: number, a: number) {
  const ann = a * 2;
  const s = x + y;
  let d = s;
  for (let i = 0; i < 64; i++) {
    const dp = (((d * d) / (2 * x)) * d) / (2 * y);
    const next = ((ann * s + 2 * dp) * d) / ((ann - 1) * d + 3 * dp);
    if (Math.abs(next - d) < 1e-7) return next;
    d = next;
  }
  return d;
}

/** What a pool pays for `amount` of `from`. */
export function payout(p: Pool, from: string, amount: number): number {
  const [x, y] = from === p.coins[0] ? p.reserves : [p.reserves[1], p.reserves[0]];
  if (!p.stable) {
    const paid = amount * (1 - p.fee);
    return (y * paid) / (x + paid);
  }
  const d = invariant(x, y, p.a);
  const ann = p.a * 2;
  const x1 = x + amount;
  const c = (((d * d) / (2 * x1)) * d) / (2 * ann);
  const b = x1 + d / ann;
  let y1 = d;
  for (let i = 0; i < 64; i++) {
    const next = (y1 * y1 + c) / (2 * y1 + b - d);
    if (Math.abs(next - y1) < 1e-7) break;
    y1 = next;
  }
  return Math.max(0, y - y1) * (1 - p.fee);
}

/**
 * The largest swap of `from` that still pays its fair value less `slip`. `price` gives a coin's
 * value in dollars.
 */
export function takes(p: Pool, from: string, price: (sym: string) => number, slip: number): number {
  const to = p.coins[p.coins[0] === from ? 1 : 0];
  const floor = (price(from) / price(to)) * (1 - slip);
  const ok = (v: number) => payout(p, from, v) >= v * floor;
  if (!ok(1)) return 0;
  let lo = 1;
  let hi = 2;
  while (ok(hi) && hi < 1e12) [lo, hi] = [hi, hi * 2];
  for (let i = 0; i < 40; i++) {
    const mid = (lo + hi) / 2;
    if (ok(mid)) lo = mid;
    else hi = mid;
  }
  return lo;
}

/** The most of `sym` that one pool of `venue` takes now, or of any venue. */
export function depthOf(pools: Pool[], sym: string, price: (sym: string) => number, slip: number, venue?: Venue): number {
  return pools
    .filter((p) => p.coins.includes(sym) && (!venue || p.venue === venue))
    .reduce((most, p) => Math.max(most, takes(p, sym, price, slip)), 0);
}
