// Keeps the testnet demo pool near one SAFE per DUSD.
//
// The demo's price feeds are set by hand, but its DUSD/SAFE Soroswap pool is a real pool: every
// demo guard that fires sells DUSD into it. After enough fires a DUSD buys too little SAFE, the
// pool pays less than the oracle price minus the guard's slippage limit, and Tripwire refuses to
// swap, as it should. The demo would then stop working. So, when a DUSD buys more than 1% away
// from one SAFE, this takes coins from the demo faucet and swaps them the other way. A real
// market needs no such help: this exists only because the demo's prices are made up.

import { dep, EXPLORER, keeper, log, read, send, short, sv } from './chain.mjs';

const DRIFT = 0.01; // leave the pool alone within 1% of one SAFE per DUSD
const SLIPPAGE_BPS = 100n; // on the swap made here

const REASONS = { 5: 'the faucet gave to this account less than an hour ago' };

/** What a swap of `x` pays out, by Soroswap's constant-product rule with its 0.3% fee. */
const out = (x, resIn, resOut) => (x * 997n * resOut) / (resIn * 1000n + x * 997n);

/** How much to put in so that both sides of the pool end up about equal. */
function toEven(resIn, resOut) {
  let lo = 0n;
  let hi = resOut - resIn;
  while (hi - lo > 1n) {
    const x = (lo + hi) / 2n;
    if (resIn + x < resOut - out(x, resIn, resOut)) lo = x;
    else hi = x;
  }
  return lo;
}

/** Checks the pool and swaps it back toward one SAFE per DUSD. Returns what it did, or null. */
export async function tendDemoPool() {
  const { DUSD, SAFE } = dep.tokens;
  const [r0, r1] = await read(dep.pair, 'get_reserves', []);
  const [safe, dusd] = (await read(dep.pair, 'token_0', [])) === SAFE ? [r0, r1] : [r1, r0];
  const ratio = Number(safe) / Number(dusd); // SAFE a DUSD buys, before fees
  if (Math.abs(1 - ratio) <= DRIFT) return null;

  // Too much DUSD in the pool: put SAFE in. Too much SAFE: put DUSD in.
  const [coinIn, coinOut, resIn, resOut] = ratio < 1 ? [SAFE, DUSD, safe, dusd] : [DUSD, SAFE, dusd, safe];
  const nameIn = coinIn === SAFE ? 'SAFE' : 'DUSD';
  const me = keeper.publicKey();
  try {
    await send(coinIn, 'faucet', [sv.addr(me)]);
  } catch (e) {
    log(`demo pool: no ${nameIn} from the faucet (${short(e, REASONS)}), using what the account holds`);
  }
  const want = toEven(resIn, resOut);
  const have = await read(coinIn, 'balance', [sv.addr(me)]);
  const amountIn = want < have ? want : have;
  if (amountIn <= 0n) return { ratio, swapped: 0n };

  const path = [coinIn, coinOut];
  const quote = (await read(dep.router, 'router_get_amounts_out', [sv.i128(amountIn), sv.addrs(path)])).at(-1);
  const deadline = Math.floor(Date.now() / 1000) + 600;
  const hash = await send(dep.router, 'swap_exact_tokens_for_tokens', [
    sv.i128(amountIn),
    sv.i128((quote * (10_000n - SLIPPAGE_BPS)) / 10_000n),
    sv.addrs(path),
    sv.addr(me),
    sv.u64(deadline),
  ]);
  const units = (v) => (Number(v) / 1e7).toFixed(2);
  log(`demo pool at ${ratio.toFixed(4)} SAFE per DUSD: swapped ${units(amountIn)} ${nameIn} in  ${EXPLORER}/tx/${hash}`);
  return { ratio, swapped: amountIn };
}
