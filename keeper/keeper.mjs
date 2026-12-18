#!/usr/bin/env node
// Tripwire keeper.
//
// Walks every live guard on Stellar testnet and pokes the ones that need it. `poke` is open to
// anyone: it arms a guard when the oracle median falls below the guard's line, stands it down
// when the price comes back, and fires the swap once the price has stayed below for the
// guard's confirmation window. The contract pays the keeper a small tip out of each swap.
//
//   node keeper.mjs             one pass over all guards
//   node keeper.mjs --for 270   keep watching for 270 seconds, one pass every 20 seconds
//
// It signs with KEEPER_SECRET when that is set. Otherwise it makes a fresh testnet account and
// has Friendbot fund it the first time there is something to send, so there is no key to keep.

import { readFileSync } from 'node:fs';
import { Account, Address, Contract, Keypair, nativeToScVal, rpc, scValToNative, TransactionBuilder } from '@stellar/stellar-sdk';

const dep = JSON.parse(readFileSync(new URL('../deployments/testnet.json', import.meta.url), 'utf8'));
const server = new rpc.Server(process.env.TRIPWIRE_RPC || dep.rpc);
const PASSPHRASE = dep.passphrase;
const TRIPWIRE = dep.tripwire;
const FRIENDBOT = 'https://friendbot.stellar.org';
const EXPLORER = 'https://stellar.expert/explorer/testnet';
const EVERY_SECS = 20;
const PAGE = 50;

const argv = process.argv.slice(2);
const forAt = argv.indexOf('--for');
const RUN_FOR_SECS = forAt >= 0 ? Number(argv[forAt + 1]) || 0 : 0;

const keeper = process.env.KEEPER_SECRET ? Keypair.fromSecret(process.env.KEEPER_SECRET) : Keypair.random();
let funded = Boolean(process.env.KEEPER_SECRET);

// ───────────── chain access ─────────────

const u64 = (v) => nativeToScVal(BigInt(v), { type: 'u64' });
const u32 = (v) => nativeToScVal(v, { type: 'u32' });
const addr = (a) => Address.fromString(a).toScVal();
/** Unit enum variants decode as ['Name']. */
const tag = (v) => (Array.isArray(v) ? v[0] : v);

function call(source, method, args) {
  return new TransactionBuilder(source, { fee: '10000', networkPassphrase: PASSPHRASE })
    .addOperation(new Contract(TRIPWIRE).call(method, ...args))
    .setTimeout(120)
    .build();
}

/** Simulates a call. The source account never has to exist for that. */
async function read(method, args) {
  const sim = await server.simulateTransaction(call(new Account(keeper.publicKey(), '0'), method, args));
  if (rpc.Api.isSimulationError(sim)) throw new Error(sim.error);
  return scValToNative(sim.result.retval);
}

async function send(method, args) {
  if (!funded) {
    const r = await fetch(`${FRIENDBOT}/?addr=${encodeURIComponent(keeper.publicKey())}`);
    if (!r.ok) throw new Error(`Friendbot refused to fund the keeper (HTTP ${r.status})`);
    funded = true;
    log(`keeper ${keeper.publicKey()} funded by Friendbot`);
  }
  const tx = await server.prepareTransaction(call(await server.getAccount(keeper.publicKey()), method, args));
  tx.sign(keeper);
  const sent = await server.sendTransaction(tx);
  if (sent.status !== 'PENDING') throw new Error(`the network answered ${sent.status}`);
  const done = await server.pollTransaction(sent.hash, { attempts: 40, sleepStrategy: () => 1500 });
  if (done.status !== rpc.Api.GetTransactionStatus.SUCCESS) throw new Error(`tx ${sent.hash} ended ${done.status}`);
  return sent.hash;
}

// ───────────── one pass ─────────────

async function liveGuards() {
  const { sequence } = await server.getLatestLedger();
  const live = [];
  for (let start = 1n; ; ) {
    const page = await read('guards', [u64(start), u32(PAGE)]);
    for (const g of page) {
      const state = tag(g.state);
      if ((state === 'Watching' || state === 'Armed') && g.expiration_ledger > sequence) live.push(g);
    }
    if (page.length < PAGE) break;
    start = BigInt(page[page.length - 1].id) + 1n;
  }
  return live;
}

const feedKey = (feed) => JSON.stringify(feed, (_, v) => (typeof v === 'bigint' ? v.toString() : v));

async function pass() {
  const guards = await liveGuards();
  // A guard keeps the oracle set it was created with; guards with the same set share one check.
  const healthBySet = new Map();
  let sent = 0;
  for (const g of guards) {
    const key = feedKey(g.watch_feed);
    if (!healthBySet.has(key)) healthBySet.set(key, await read('guard_health', [u64(g.id)]));
    const h = healthBySet.get(key);
    const state = tag(g.state);
    if (!h.ok) continue; // no quorum of fresh, agreeing feeds: poke would only answer Unsure
    if (state === 'Watching' && h.price >= g.trigger) continue; // above the line, nothing to do

    let verdict;
    try {
      verdict = tag(await read('poke', [u64(g.id), addr(keeper.publicKey())]));
    } catch (e) {
      once(`#${g.id} cannot fire yet: ${short(e)}`);
      continue;
    }
    if (verdict !== 'Armed' && verdict !== 'Disarmed' && verdict !== 'Fired') continue; // Waiting, Healthy, Unsure
    try {
      const hash = await send('poke', [u64(g.id), addr(keeper.publicKey())]);
      log(`#${g.id} ${verdict.toLowerCase()}  ${EXPLORER}/tx/${hash}`);
      sent++;
    } catch (e) {
      log(`#${g.id} ${verdict.toLowerCase()} failed: ${short(e)}`);
    }
  }
  return { live: guards.length, sent };
}

// ───────────── run ─────────────

function log(msg) {
  console.log(`${new Date().toISOString().slice(0, 19)}Z  ${msg}`);
}

const REASONS = {
  13: 'the owner has nothing left to move (no balance or allowance)',
  14: 'the exit coin is not healthy either, so it will not flee into it',
  15: 'the pool would pay less than the oracle price allows',
};

function short(e) {
  const s = String(e?.message ?? e);
  const code = s.match(/Error\(Contract, #(\d+)\)/);
  if (code) return REASONS[code[1]] ?? `contract error #${code[1]}`;
  return s.split('\n')[0].slice(0, 200);
}

/** Logs a message the first time it comes up in this run. */
const said = new Set();
function once(msg) {
  if (said.has(msg)) return;
  said.add(msg);
  log(msg);
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const started = Date.now();
let passes = 0;
let failed = 0;
for (;;) {
  passes++;
  try {
    const r = await pass();
    log(`pass ${passes}: ${r.live} live guard${r.live === 1 ? '' : 's'}, ${r.sent} poked`);
  } catch (e) {
    failed++;
    log(`pass ${passes} failed: ${short(e)}`);
  }
  if ((Date.now() - started) / 1000 + EVERY_SECS > RUN_FOR_SECS) break;
  await sleep(EVERY_SECS * 1000);
}
if (failed === passes) process.exit(1);
