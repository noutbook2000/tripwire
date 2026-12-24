#!/usr/bin/env node
// Tripwire keeper.
//
// Walks every live guard on Stellar testnet and pokes the ones that need it. `poke` is open to
// anyone: it arms a guard when the oracle median falls below the guard's line, stands it down
// when the price comes back, and fires the swap once the price has stayed below for the
// guard's confirmation window. When the pool is too shallow for all of it, the contract sells the
// part that fits and the next passes sell the rest. It pays the keeper a small tip out of each swap.
//
//   node keeper.mjs                     one pass over all guards
//   node keeper.mjs --for 3300          keep watching for 55 minutes, one pass every 20 seconds
//   node keeper.mjs --tend-demo-pool    put the demo's DUSD/SAFE pool back near one to one first,
//                                       and every 10 minutes while watching (see demo-pool.mjs;
//                                       GitHub Actions runs it this way)
//   node keeper.mjs --tend-demo-feeds   renew demo price feeds nobody has set for two days, first
//                                       and every 10 minutes while watching (see demo-feeds.mjs)
//   node keeper.mjs --alerts            after each pass, push an alert to the guard's owner through
//                                       ntfy for every new Tripwire event (see alerts.mjs)
//
// Testnet access, and how the keeper gets an account without keeping a key, is in chain.mjs.

import { sendAlerts } from './alerts.mjs';
import { dep, EXPLORER, keeper, log, read, send, server, short as shortError, sv, tag } from './chain.mjs';
import { tendDemoFeeds } from './demo-feeds.mjs';
import { tendDemoPool } from './demo-pool.mjs';

const TRIPWIRE = dep.tripwire;
const EVERY_SECS = 20;
const PAGE = 50;

const argv = process.argv.slice(2);
const forAt = argv.indexOf('--for');
const RUN_FOR_SECS = forAt >= 0 ? Number(argv[forAt + 1]) || 0 : 0;
const TEND_POOL = argv.includes('--tend-demo-pool');
const TEND_FEEDS = argv.includes('--tend-demo-feeds');
const ALERTS = argv.includes('--alerts');

// ───────────── one pass ─────────────

async function liveGuards() {
  const { sequence } = await server.getLatestLedger();
  const live = [];
  for (let start = 1n; ; ) {
    const page = await read(TRIPWIRE, 'guards', [sv.u64(start), sv.u32(PAGE)]);
    for (const g of page) {
      const state = tag(g.state);
      if ((state === 'Watching' || state === 'Armed') && g.expiration_ledger > sequence) live.push(g);
    }
    if (page.length < PAGE) break;
    start = BigInt(page[page.length - 1].id) + 1n;
  }
  return live;
}

/** The poke results that change a guard, and how the log calls them. */
const DONE = { Armed: 'armed', Disarmed: 'disarmed', Fired: 'fired', FiredPart: 'sold a part' };

const feedKey = (feed) => JSON.stringify(feed, (_, v) => (typeof v === 'bigint' ? v.toString() : v));

async function pass() {
  const guards = await liveGuards();
  // A guard keeps the oracle set it was created with; guards with the same set share one check.
  const healthBySet = new Map();
  let sent = 0;
  for (const g of guards) {
    const key = feedKey(g.watch_feed);
    if (!healthBySet.has(key)) healthBySet.set(key, await read(TRIPWIRE, 'guard_health', [sv.u64(g.id)]));
    const h = healthBySet.get(key);
    const state = tag(g.state);
    if (!h.ok) continue; // no quorum of fresh, agreeing feeds: poke would only answer Unsure
    if (state === 'Watching' && h.price >= g.trigger) continue; // above the line, nothing to do

    let verdict;
    try {
      verdict = tag(await read(TRIPWIRE, 'poke', [sv.u64(g.id), sv.addr(keeper.publicKey())]));
    } catch (e) {
      once(`#${g.id} cannot fire yet: ${short(e)}`);
      continue;
    }
    const did = DONE[verdict];
    if (!did) continue; // Waiting, Healthy, Unsure
    try {
      const hash = await send(TRIPWIRE, 'poke', [sv.u64(g.id), sv.addr(keeper.publicKey())]);
      log(`#${g.id} ${did}  ${EXPLORER}/tx/${hash}`);
      sent++;
    } catch (e) {
      log(`#${g.id} ${did} failed: ${short(e)}`);
    }
  }
  return { live: guards.length, sent };
}

// ───────────── run ─────────────

const REASONS = {
  13: 'the owner has nothing left to move (no balance or allowance)',
  14: 'the exit coin is not healthy either, so it will not flee into it',
  15: 'the pool would pay less than the oracle price allows, even for a small part',
};

const short = (e) => shortError(e, REASONS);

/** Logs a message the first time it comes up in this run. */
const said = new Set();
function once(msg) {
  if (said.has(msg)) return;
  said.add(msg);
  log(msg);
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const TEND_EVERY_SECS = 600;

async function tendFeeds() {
  try {
    if (!(await tendDemoFeeds())) once('demo feeds: every demo coin set in the last two days');
  } catch (e) {
    log(`demo feeds not tended: ${shortError(e)}`);
  }
}

async function tend() {
  try {
    if (!(await tendDemoPool())) once('demo pool within 1% of one SAFE per DUSD');
  } catch (e) {
    log(`demo pool not tended: ${shortError(e)}`); // its errors come from the router and tokens, not Tripwire
  }
}

const started = Date.now();
let tended = 0;
let passes = 0;
let failed = 0;
let poked = 0;
let lastLive = -1;
for (;;) {
  if ((TEND_FEEDS || TEND_POOL) && Date.now() - tended >= TEND_EVERY_SECS * 1000) {
    tended = Date.now();
    if (TEND_FEEDS) await tendFeeds(); // first: a guard can only arm or fire on fresh prices
    if (TEND_POOL) await tend();
  }
  passes++;
  try {
    const r = await pass();
    poked += r.sent;
    // a long watch logs only what changed, not every quiet pass
    if (passes === 1 || r.sent > 0 || r.live !== lastLive) {
      log(`pass ${passes}: ${r.live} live guard${r.live === 1 ? '' : 's'}, ${r.sent} poked`);
    }
    lastLive = r.live;
  } catch (e) {
    failed++;
    log(`pass ${passes} failed: ${short(e)}`);
  }
  if (ALERTS) {
    try {
      await sendAlerts(); // after the pass, so the events of its own pokes are seen at once
    } catch (e) {
      once(`alerts not sent: ${shortError(e)}`);
    }
  }
  if ((Date.now() - started) / 1000 + EVERY_SECS > RUN_FOR_SECS) break;
  await sleep(EVERY_SECS * 1000);
}
if (passes > 1) log(`done: ${passes} passes in ${Math.round((Date.now() - started) / 1000)} s, ${poked} poked, ${failed} failed`);
if (failed === passes) process.exit(1);
