// Live peg monitor: reads real SEP-40 oracles on Stellar mainnet by simulation (free, read-only)
// and applies the same rule as the Tripwire contract: drop stale and missing readings, drop
// readings more than 2% off the first median, take the median of the rest.
import { Asset, MuxedAccount, StrKey } from '@stellar/stellar-sdk';
import { Chain, sv } from './soroban';
import { COINS, MAINNET_PASSPHRASE, MAINNET_RPCS, MAX_DEV_BPS, ORACLES, type CoinSpec, type SourceSpec } from './config';
import { median } from './format';

export const mainnet = new Chain(MAINNET_RPCS, MAINNET_PASSPHRASE);

type PriceData = { price: bigint; timestamp: bigint };

export type SourceStatus = 'used' | 'stale' | 'missing' | 'outlier';

export type SourceReading = {
  label: string;
  note?: string;
  oracleId: string;
  /** In the coin's peg currency (USD or EUR). */
  price: number | null;
  ageSec: number | null;
  status: SourceStatus;
};

export type PegStatus = 'peg' | 'drift' | 'depeg' | 'unknown';

export type CoinReading = {
  coin: CoinSpec;
  price: number | null;
  devBps: number | null;
  status: PegStatus;
  used: number;
  quorum: number;
  sources: SourceReading[];
  history: { t: number; p: number }[];
};

export type Board = { at: number; coins: CoinReading[]; eurUsd: number | null };

const assetVal = (a: SourceSpec['asset']) => ('stellar' in a ? sv.stellarAsset(a.stellar) : sv.otherAsset(a.other));

async function last(spec: SourceSpec): Promise<PriceData | null> {
  try {
    return await mainnet.read<PriceData | null>(ORACLES[spec.oracle].id, 'lastprice', [assetVal(spec.asset)]);
  } catch {
    return null;
  }
}

async function series(oracleId: string, asset: SourceSpec['asset'], n = 20): Promise<PriceData[]> {
  try {
    const v = await mainnet.read<PriceData[] | null>(oracleId, 'prices', [assetVal(asset), sv.u32(n)]);
    return (v ?? []).slice().sort((a, b) => Number(a.timestamp - b.timestamp));
  } catch {
    return [];
  }
}

const scale = (p: bigint, decimals: number) => Number(p) / 10 ** decimals;
const secs = (ts: bigint) => {
  const t = Number(ts);
  return t > 1e11 ? Math.floor(t / 1000) : t;
};

/** Value at or just before t in a sorted series. */
function at(s: { t: number; p: number }[], t: number): number | null {
  let v: number | null = null;
  for (const x of s) {
    if (x.t <= t) v = x.p;
    else break;
  }
  return v ?? s[0]?.p ?? null;
}

/** History window shown in charts. */
export const WINDOW_SEC = 100 * 60;

/** Keep the last WINDOW_SEC; carry the value in force at the window start; extend to now. */
function windowed(h: { t: number; p: number }[], now: number) {
  const from = now - WINDOW_SEC;
  const before = h.filter((x) => x.t < from).at(-1);
  const inside = h.filter((x) => x.t >= from);
  const out = before ? [{ t: from, p: before.p }, ...inside] : inside;
  const lastPt = out.at(-1);
  if (lastPt && lastPt.t < now - 60) out.push({ t: now, p: lastPt.p });
  h.splice(0, h.length, ...out);
}

function decide(readings: SourceReading[], quorum: number) {
  const fresh = readings.filter((r) => r.status === 'used' && r.price !== null).map((r) => r.price as number);
  const m0 = median(fresh);
  const kept: number[] = [];
  for (const r of readings) {
    if (r.status !== 'used' || r.price === null || m0 === null) continue;
    if (Math.abs(r.price - m0) * 10_000 > m0 * MAX_DEV_BPS) r.status = 'outlier';
    else kept.push(r.price);
  }
  const ok = kept.length >= quorum && kept.length > 0;
  return { price: ok ? median(kept) : null, used: kept.length };
}

function pegStatus(devBps: number | null): PegStatus {
  if (devBps === null) return 'unknown';
  const d = Math.abs(devBps);
  if (d < 50) return 'peg';
  if (d < 200) return 'drift';
  return 'depeg';
}

export async function loadBoard(): Promise<Board> {
  const now = Math.floor(Date.now() / 1000);

  // everything in parallel: last prices, EUR/USD, and the 5-minute history series
  const lastP = COINS.map((c) => Promise.all(c.sources.map(last)));
  const eurFx = mainnet
    .read<PriceData | null>(ORACLES.fiat.id, 'lastprice', [sv.otherAsset('EUR')])
    .catch(() => null);
  const eurHistP = series(ORACLES.fiat.id, { other: 'EUR' });
  const usdcHistP = series(ORACLES.reflector.id, { other: 'USDC' });
  const histP = COINS.map((c) => series(ORACLES[c.history.oracle].id, c.history.asset));

  const [lasts, eurRaw, eurHistRaw, usdcHistRaw, hists] = await Promise.all([
    Promise.all(lastP),
    eurFx,
    eurHistP,
    usdcHistP,
    Promise.all(histP),
  ]);

  const eurUsd = eurRaw ? scale(eurRaw.price, ORACLES.fiat.decimals) : null;
  const eurHist = eurHistRaw.map((x) => ({ t: secs(x.timestamp), p: scale(x.price, ORACLES.fiat.decimals) }));
  const usdcHistUsd = usdcHistRaw.map((x) => ({ t: secs(x.timestamp), p: scale(x.price, ORACLES.reflector.decimals) }));

  // USDC first: Stellar DEX prices are quoted in USDC and need its USD price
  const readingsFor = (ci: number, usdc: number | null): SourceReading[] => {
    const c = COINS[ci];
    return c.sources.map((s, si) => {
      const o = ORACLES[s.oracle];
      const pd = lasts[ci][si];
      const base = { label: s.label ?? o.name, note: o.note, oracleId: o.id };
      if (!pd || pd.price <= 0n) return { ...base, price: null, ageSec: null, status: 'missing' as const };
      let usd = scale(pd.price, o.decimals);
      if (s.oracle === 'dex') {
        if (usdc === null) return { ...base, price: null, ageSec: null, status: 'missing' as const };
        usd *= usdc;
      }
      const price = c.peg === 'EUR' ? (eurUsd ? usd / eurUsd : null) : usd;
      const ageSec = Math.max(0, now - secs(pd.timestamp));
      const status: SourceStatus = price === null ? 'missing' : ageSec <= o.maxAge ? 'used' : 'stale';
      return { ...base, price, ageSec, status };
    });
  };

  const coins: CoinReading[] = [];
  let usdcPrice: number | null = null;
  COINS.forEach((c, ci) => {
    const quorum = Math.min(2, c.sources.length);
    const sources = readingsFor(ci, usdcPrice);
    const { price, used } = decide(sources, quorum);
    if (c.sym === 'USDC') usdcPrice = price;
    const o = ORACLES[c.history.oracle];
    const history = hists[ci].map((x) => {
      const t = secs(x.timestamp);
      let p = scale(x.price, o.decimals);
      if (c.history.oracle === 'dex') p *= at(usdcHistUsd, t) ?? usdcPrice ?? 1;
      if (c.peg === 'EUR') p /= at(eurHist, t) ?? eurUsd ?? 1;
      return { t, p };
    });
    const devBps = price === null ? null : (price - 1) * 10_000;
    windowed(history, now);
    coins.push({ coin: c, price, devBps, status: pegStatus(devBps), used, quorum, sources, history });
  });

  return { at: now, coins, eurUsd };
}

// ───────── a wallet's stablecoins (Horizon, read-only) ─────────

export const HORIZON = 'https://horizon.stellar.org';

export type Holding = { coin: CoinSpec; balance: number };

/** Normalizes a pasted address to its G account: trims it, and takes a muxed (M…) one's base account. */
export function accountOf(text: string): string | null {
  const a = text.trim().toUpperCase();
  if (StrKey.isValidEd25519PublicKey(a)) return a;
  if (StrKey.isValidMed25519PublicKey(a)) return MuxedAccount.fromAddress(a, '0').baseAccount().accountId();
  return null;
}

/**
 * The stablecoins the monitor watches that an account holds, from one Horizon request. Each coin
 * is matched by its contract address, derived from the asset's code and issuer, so a look-alike
 * asset with the same code from another issuer never counts. null when the account doesn't exist.
 */
export async function holdingsOf(account: string): Promise<Holding[] | null> {
  const r = await fetch(`${HORIZON}/accounts/${account}`);
  if (r.status === 404) return null;
  if (!r.ok) throw new Error(`Horizon answered HTTP ${r.status}`);
  const a = (await r.json()) as { balances: { asset_code?: string; asset_issuer?: string; balance: string }[] };
  const bySac = new Map(COINS.map((c) => [c.sac, c]));
  const out: Holding[] = [];
  for (const b of a.balances) {
    if (!b.asset_code || !b.asset_issuer) continue;
    const coin = bySac.get(new Asset(b.asset_code, b.asset_issuer).contractId(MAINNET_PASSPHRASE));
    if (coin) out.push({ coin, balance: Number(b.balance) });
  }
  return out;
}
