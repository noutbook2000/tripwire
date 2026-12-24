// The Tripwire contract and the demo pieces on testnet.
import { Address, rpc, scValToNative, xdr, type SorobanDataBuilder } from '@stellar/stellar-sdk';
import { Chain, ContractError, invoke, sv, type Sent, type Signer } from './soroban';
import { TESTNET } from './config';

export const testnet = new Chain([TESTNET.rpc], TESTNET.passphrase);

export const XLM_SAC = 'CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC';
export const DUSD = TESTNET.tokens.DUSD;
export const SAFE = TESTNET.tokens.SAFE;
export const TW = TESTNET.tripwire;

// ───────────── decoded shapes (scValToNative) ─────────────

type Tag<T extends string> = [T];
export type ReadingStatus = 'Used' | 'Stale' | 'Missing' | 'Outlier';
export type GuardState = 'Watching' | 'Armed' | 'Fired' | 'Cancelled';
export type PokeResult = 'Healthy' | 'Unsure' | 'Armed' | 'Waiting' | 'Disarmed' | 'Fired' | 'FiredPart';

export type Reading = { oracle: string; price: bigint; timestamp: bigint; status: Tag<ReadingStatus> };
export type Health = { price: bigint; used: number; quorum: number; ok: boolean; readings: Reading[]; at: bigint };
/** What a guard has sold: totals over its swaps, and the time, price and keeper of the last one. */
export type FireRecord = { at: bigint; price: bigint; amount_in: bigint; amount_out: bigint; tip: bigint; keeper: string; parts: number };
export type Guard = {
  id: bigint;
  owner: string;
  watch: string;
  exit: string;
  /** The route on Soroswap, and the Aquarius pools to try as well. */
  path: string[];
  pools: string[];
  trigger: bigint;
  confirm_secs: bigint;
  max_slippage_bps: number;
  tip_bps: number;
  cap: bigint;
  expiration_ledger: number;
  state: Tag<GuardState>;
  created_at: bigint;
  armed_at: bigint;
  outcome: ['None'] | ['Fired', FireRecord];
};
/** Where a guard sells: on Soroswap, in an Aquarius pool, or nowhere for now. */
export type Venue = ['None'] | ['Soroswap'] | ['Aquarius', string];
/** The exchange's name, for a sentence. */
export const exchange = (at: unknown) => (tag<string>(at) === 'Aquarius' ? 'Aquarius' : 'Soroswap');
export type Preview = {
  watch: Health;
  exit: Health;
  amount_in: bigint;
  fair_out: bigint;
  min_out: bigint;
  quote_out: bigint;
  /** What one firing poke would swap now: all of it, a part, or 0 when every pool pays too little. */
  part_in: bigint;
  part_out: bigint;
  part_at: Venue;
  fires_in: bigint;
};

export const tag = <T extends string>(v: unknown): T => (Array.isArray(v) ? v[0] : v) as T;
/** What a guard has sold so far, if anything. It can still be live, with a part left to sell. */
export const sold = (g: Guard): FireRecord | null => (g.outcome[0] === 'Fired' ? g.outcome[1] : null);

// ───────────── reads ─────────────

export const health = (token: string) => testnet.read<Health>(TW, 'health', [sv.addr(token)]);
export const guardsOf = (owner: string) => testnet.read<Guard[]>(TW, 'guards_of', [sv.addr(owner)]);
export const preview = (id: bigint) => testnet.read<Preview>(TW, 'preview', [sv.u64(id)]);
export const guardCount = () => testnet.read<bigint>(TW, 'guard_count');

export async function balance(token: string, who: string): Promise<bigint> {
  try {
    return await testnet.read<bigint>(token, 'balance', [sv.addr(who)]);
  } catch {
    return 0n;
  }
}

export async function balances(who: string) {
  const [xlm, dusd, safe] = await Promise.all([balance(XLM_SAC, who), balance(DUSD, who), balance(SAFE, who)]);
  return { xlm, dusd, safe };
}

export type FeedPrice = { price: bigint; timestamp: bigint } | null;

/** Latest price of `token` on each of the three demo feeds. */
export function feedPrices(token: string): Promise<FeedPrice[]> {
  return Promise.all(
    TESTNET.feeds.map((f) => testnet.read<FeedPrice>(f, 'lastprice', [sv.stellarAsset(token)]).catch(() => null)),
  );
}

/** Whether the account exists on testnet (a new Freighter account has to be funded first). Null when unsure. */
export async function accountExists(address: string): Promise<boolean | null> {
  try {
    await testnet.server.getAccount(address);
    return true;
  } catch (e) {
    return /not found|404/i.test(String((e as Error)?.message ?? e)) ? false : null;
  }
}

export async function latestLedger(): Promise<number> {
  return (await testnet.server.getLatestLedger()).sequence;
}

/** What a poke by `keeper` would do right now, without sending it. */
export async function simulatePoke(keeper: string, id: bigint): Promise<PokeResult | 'Error'> {
  try {
    return tag<PokeResult>(await testnet.read(TW, 'poke', [sv.u64(id), sv.addr(keeper)], keeper));
  } catch {
    return 'Error';
  }
}

// ───────────── writes ─────────────

export const faucet = (w: Signer, token: string) => invoke(testnet, w, token, 'faucet', [sv.addr(w.address)]);

export type NewGuard = {
  trigger: number;
  confirmSecs: number;
  slippageBps: number;
  tipBps: number;
  cap: bigint;
  days: number;
};

const SPARE_IDS = 5;

/**
 * Guard ids go up by one, and a transaction has to name every entry it may write. When someone else
 * draws first, ours gets the next id, so name a few more: then both go through.
 */
function spareIds(data: SorobanDataBuilder) {
  const ids = data.getReadWrite().flatMap((k) => {
    const key = k.type === 'contractData' ? scValToNative(k.value.key) : null;
    return Array.isArray(key) && key[0] === 'Guard' ? [key[1] as bigint] : [];
  });
  if (!ids.length) return;
  const ours = ids.reduce((a, b) => (a > b ? a : b));
  const keys = Array.from({ length: SPARE_IDS }, (_, i) =>
    xdr.LedgerKey.contractData(
      new xdr.LedgerKeyContractData({
        contract: Address.fromString(TW).toScAddress(),
        key: sv.vec([sv.sym('Guard'), sv.u64(ours + BigInt(i + 1))]),
        durability: xdr.ContractDataDurability.persistent,
      }),
    ),
  );
  data.appendFootprint([], keys);
  // the simulation didn't count them: a little more work, and a named guard that exists by then
  // counts as written in full (about 2 KB)
  const { instructions, diskReadBytes, writeBytes } = data.build().resources;
  data.setResources(instructions + 500_000, diskReadBytes, writeBytes + SPARE_IDS * 2_500);
}

export async function createGuard(w: Signer, p: NewGuard): Promise<Sent> {
  const expiration = (await latestLedger()) + Math.round((p.days * 86_400) / 5);
  const params = sv.struct({
    watch: sv.addr(DUSD),
    exit: sv.addr(SAFE),
    path: sv.vec([sv.addr(DUSD), sv.addr(SAFE)]),
    pools: sv.vec(TESTNET.pools.map(sv.addr)),
    trigger: sv.i128(BigInt(Math.round(p.trigger * 1e6)) * 100_000_000n),
    confirm_secs: sv.u64(p.confirmSecs),
    max_slippage_bps: sv.u32(p.slippageBps),
    tip_bps: sv.u32(p.tipBps),
    cap: sv.i128(p.cap),
    expiration_ledger: sv.u32(expiration),
  });
  return invoke(testnet, w, TW, 'create_guard', [sv.addr(w.address), params], spareIds);
}

export const cancelGuard = (w: Signer, id: bigint) => invoke(testnet, w, TW, 'cancel_guard', [sv.u64(id)]);

export const poke = (w: Signer, id: bigint) => invoke(testnet, w, TW, 'poke', [sv.u64(id), sv.addr(w.address)]);

export const setFeed = (w: Signer, feed: string, token: string, p14: bigint) =>
  invoke(testnet, w, feed, 'set_price', [sv.addr(w.address), sv.stellarAsset(token), sv.i128(p14)]);

/**
 * Swap the exit coin back into the guarded one through the Soroswap pool, so the demo can run
 * again without the hourly faucet and the pools return to balance. Accepts up to 3% under the quote.
 */
export async function swapBack(w: Signer, amountIn: bigint): Promise<Sent> {
  const path = [sv.addr(SAFE), sv.addr(DUSD)];
  const quote = await testnet.read<bigint[]>(TESTNET.router, 'router_get_amounts_out', [sv.i128(amountIn), sv.vec(path)]);
  const minOut = (quote[quote.length - 1] * 97n) / 100n;
  const deadline = Math.floor(Date.now() / 1000) + 600;
  return invoke(testnet, w, TESTNET.router, 'swap_exact_tokens_for_tokens', [
    sv.i128(amountIn),
    sv.i128(minOut),
    sv.vec(path),
    sv.addr(w.address),
    sv.u64(deadline),
  ]);
}

// ───────────── events ─────────────

export type TwEvent = {
  kind: 'market_set' | 'guard_created' | 'guard_armed' | 'guard_disarmed' | 'guard_fired' | 'guard_cancelled' | string;
  id?: bigint;
  owner?: string;
  data: Record<string, unknown>;
  ledger: number;
  at: number;
  hash: string;
};

export async function recentEvents(limit = 40): Promise<TwEvent[]> {
  // Public RPCs scan about 10,000 ledgers (~14 hours) per request and return nothing for a wider
  // window, so look back 9,000 ledgers and page forward with the cursor.
  const latest = await latestLedger();
  const out: TwEvent[] = [];
  let req: rpc.Server.GetEventsRequest = {
    startLedger: Math.max(1, latest - 9_000),
    filters: [{ type: 'contract', contractIds: [TW] }],
    limit: 200,
  };
  for (let page = 0; page < 5; page++) {
    const r = await testnet.server.getEvents(req);
    for (const e of r.events) {
      const topics = e.topic.map((t: xdr.ScVal) => scValToNative(t));
      const data = scValToNative(e.value) as Record<string, unknown>;
      out.push({
        kind: String(topics[0]),
        id: typeof topics[1] === 'bigint' ? (topics[1] as bigint) : undefined,
        owner: typeof topics[2] === 'string' ? (topics[2] as string) : undefined,
        data: data && typeof data === 'object' ? data : {},
        ledger: e.ledger,
        at: Math.floor(new Date(e.ledgerClosedAt).getTime() / 1000),
        hash: e.txHash,
      });
    }
    if (r.events.length < 200 || !r.cursor) break;
    req = { filters: req.filters, cursor: r.cursor, limit: 200 };
  }
  return out.reverse().slice(0, limit);
}

// ───────────── friendly errors ─────────────

const TRIPWIRE_ERRORS: Record<number, string> = {
  1: 'That coin is not on the market list.',
  4: 'The trigger price is out of range.',
  5: 'The swap route is not valid.',
  6: 'A limit is out of range (slippage up to 10%, tip up to 1%, confirmation up to 7 days).',
  7: 'The cap must be above zero.',
  8: 'The expiry is in the past.',
  9: 'You already have a live guard on this coin. Cancel it first.',
  10: 'Guard not found.',
  11: 'This guard is no longer live.',
  12: 'Too many guards on this address.',
  13: 'Nothing to move: the wallet holds none of the guarded coin.',
  14: 'The exit coin itself is below the trigger or has no fresh prices, so Tripwire will not swap into it.',
  15: 'The pool pays less than the slippage limit allows, even for a small part. The guard stays armed and tries again.',
};

export function explain(e: unknown, context: 'tripwire' | 'faucet' | 'feed' = 'tripwire'): string {
  if (e instanceof ContractError) {
    if (context === 'faucet' && e.code === 5) return 'The faucet gives 1,000 once an hour per wallet. Try again later.';
    if (context === 'tripwire' && e.code && TRIPWIRE_ERRORS[e.code]) return TRIPWIRE_ERRORS[e.code];
    if (/insufficient output|InsufficientOutputAmount/i.test(e.message)) return TRIPWIRE_ERRORS[15];
    const first = e.message.split('\n')[0];
    return first.length > 180 ? `${first.slice(0, 180)}…` : first;
  }
  const m = (e as Error)?.message ?? String(e);
  if (/pop-?up.*block|block.*pop-?up/i.test(m)) return 'The browser blocked the wallet’s window. Allow pop-ups for this site and try again.';
  if (/declined|rejected|denied|cancel|closed/i.test(m)) return 'Signing was cancelled.';
  if (/Account not found/i.test(m)) return 'This account has no testnet XLM yet. Fund it first.';
  return m.length > 200 ? `${m.slice(0, 200)}…` : m;
}
