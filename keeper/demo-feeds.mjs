// Keeps the testnet demo's price feeds from going stale.
//
// The demo's three price feeds are open SEP-40 contracts that visitors set by hand. A guard
// trusts a reading for three days (the market's max_age), so after three quiet days the demo
// coins have no price: Your guards shows none, and no guard can arm or fire. So:
//
// - when nobody has set a demo coin on any feed for two days, all three go back to 1.000;
// - when only some of its feeds are that old, those get their own last price again, so a
//   setup a visitor left (one source lying, a crash) stays as it was.
//
// A real feed (Reflector, RedStone) needs none of this: this exists only because the demo's
// prices are made up.

import { dep, EXPLORER, keeper, log, read, send, short, sv } from './chain.mjs';

export const QUIET_SECS = 2 * 86_400;
const NAMES = ['A', 'B', 'C'];

/**
 * What to write, given each feed's last reading for one coin ({ price, timestamp } or null).
 * Returns one entry per feed to write: { feed: index, price }, or [] when all are fresh enough.
 */
export function plan(readings, one, now, quietSecs = QUIET_SECS) {
  const age = (r) => (r ? now - Number(r.timestamp) : Infinity);
  if (readings.every((r) => age(r) >= quietSecs)) return readings.map((_, feed) => ({ feed, price: one }));
  return readings.flatMap((r, feed) => (age(r) >= quietSecs ? [{ feed, price: r ? BigInt(r.price) : one }] : []));
}

/** Checks every demo coin on every demo feed and renews what is old. Returns how many were due. */
export async function tendDemoFeeds(quietSecs = QUIET_SECS) {
  const now = Math.floor(Date.now() / 1000);
  const me = keeper.publicKey();
  let due = 0;
  for (const [name, token] of Object.entries(dep.tokens)) {
    const asset = sv.stellarAsset(token);
    const readings = await Promise.all(dep.feeds.map((f) => read(f, 'lastprice', [asset])));
    const one = 10n ** BigInt(await read(dep.feeds[0], 'decimals', []));
    for (const { feed, price } of plan(readings, one, now, quietSecs)) {
      due++;
      const r = readings[feed];
      const was = r ? `last set ${((now - Number(r.timestamp)) / 86_400).toFixed(1)} days ago` : 'never set';
      const shown = (Number(price) / Number(one)).toFixed(3);
      try {
        const hash = await send(dep.feeds[feed], 'set_price', [sv.addr(me), asset, sv.i128(price)]);
        log(`demo feeds: ${name} on source ${NAMES[feed]} set to ${shown} (${was})  ${EXPLORER}/tx/${hash}`);
      } catch (e) {
        log(`demo feeds: ${name} on source ${NAMES[feed]} not set: ${short(e)}`);
      }
    }
  }
  return due;
}
