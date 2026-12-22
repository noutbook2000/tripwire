// Testnet access shared by the keeper and the demo tenders (pool, feeds): one account, reads by
// simulation, and sends that wait for the result.
//
// It signs with KEEPER_SECRET when that is set. Otherwise it makes a fresh testnet account and
// has Friendbot fund it the first time there is something to send, so there is no key to keep.

import { readFileSync } from 'node:fs';
import { Account, Address, Contract, Keypair, nativeToScVal, rpc, scValToNative, TransactionBuilder, xdr } from '@stellar/stellar-sdk';
import { assemble, cannotPay, fits, friendbot, INCLUSION, payerFor, wrap } from './pay.mjs';

export const dep = JSON.parse(readFileSync(new URL('../deployments/testnet.json', import.meta.url), 'utf8'));
export const server = new rpc.Server(process.env.TRIPWIRE_RPC || dep.rpc);
export const EXPLORER = 'https://stellar.expert/explorer/testnet';

export const keeper = process.env.KEEPER_SECRET ? Keypair.fromSecret(process.env.KEEPER_SECRET) : Keypair.random();
let funded = Boolean(process.env.KEEPER_SECRET);

/** Contract arguments. */
export const sv = {
  u64: (v) => nativeToScVal(BigInt(v), { type: 'u64' }),
  u32: (v) => nativeToScVal(v, { type: 'u32' }),
  i128: (v) => nativeToScVal(BigInt(v), { type: 'i128' }),
  addr: (a) => Address.fromString(a).toScVal(),
  addrs: (list) => xdr.ScVal.scvVec(list.map((a) => Address.fromString(a).toScVal())),
  /** SEP-40 Asset::Stellar(address) */
  stellarAsset: (a) => xdr.ScVal.scvVec([xdr.ScVal.scvSymbol('Stellar'), Address.fromString(a).toScVal()]),
};

/** Unit enum variants decode as ['Name']. */
export const tag = (v) => (Array.isArray(v) ? v[0] : v);

function call(source, contract, method, args) {
  return new TransactionBuilder(source, { fee: INCLUSION.toString(), networkPassphrase: dep.passphrase })
    .addOperation(new Contract(contract).call(method, ...args))
    .setTimeout(120)
    .build();
}

/** Simulates a call. The source account never has to exist for that. */
export async function read(contract, method, args) {
  const sim = await server.simulateTransaction(call(new Account(keeper.publicKey(), '0'), contract, method, args));
  if (rpc.Api.isSimulationError(sim)) throw new Error(sim.error);
  return scValToNative(sim.result.retval);
}

export async function send(contract, method, args) {
  if (!funded) {
    await friendbot(keeper.publicKey());
    funded = true;
    log(`keeper ${keeper.publicKey()} funded by Friendbot`);
  }
  const raw = call(await server.getAccount(keeper.publicKey()), contract, method, args);
  const sim = await server.simulateTransaction(raw);
  if (rpc.Api.isSimulationError(sim)) throw new Error(sim.error);
  const cost = BigInt(sim.minResourceFee) + INCLUSION;
  const payer = fits(cost) ? null : await payerFor(server, dep.passphrase, cost);
  const tx = assemble(raw, sim);
  tx.sign(keeper);
  let sent = await server.sendTransaction(payer ? wrap(tx, payer) : tx);
  // the keeper has spent its XLM: the same signed transaction goes again, paid for by someone else
  if (!payer && cannotPay(sent)) sent = await server.sendTransaction(wrap(tx, await payerFor(server, dep.passphrase, cost)));
  if (sent.status !== 'PENDING') throw new Error(`the network answered ${sent.status}`);
  const done = await server.pollTransaction(sent.hash, { attempts: 40, sleepStrategy: () => 1500 });
  if (done.status !== rpc.Api.GetTransactionStatus.SUCCESS) throw new Error(`tx ${sent.hash} ended ${done.status}`);
  return sent.hash;
}

export function log(msg) {
  console.log(`${new Date().toISOString().slice(0, 19)}Z  ${msg}`);
}

/** One line for an error; contract error codes are looked up in `reasons`. */
export function short(e, reasons = {}) {
  const s = String(e?.message ?? e);
  const code = s.match(/Error\(Contract, #(\d+)\)/);
  if (code) return reasons[code[1]] ?? `contract error #${code[1]}`;
  return s.split('\n')[0].slice(0, 200);
}
