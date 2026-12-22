// Paying for a transaction when testnet is dear (the site does the same in web/src/lib/pay.ts).
//
// Soroban charges rent for what a transaction stores, and the price climbs steeply once a network's
// state outgrows its target, as testnet's did on Dec 22, 2026. A transaction's own fee field is a
// uint32, so it can't say more than about 429 XLM, and a Friendbot account holds only 10,000. A fee
// bump solves both: its fee is an int64 and another throwaway account can pay it.

import { Asset, Keypair, Operation, rpc, Transaction, TransactionBuilder } from '@stellar/stellar-sdk';

/** The offer for a place in the ledger, in stroops, on top of what the resources cost. */
export const INCLUSION = 10_000n;
/** The most a transaction's own fee field can say, in stroops. */
const FITS = 4_294_967_295n;
/** What one Friendbot account can hand over: 10,000 XLM less its reserve and small fees. */
const PURSE = 99_900_000_000n;
/** Friendbot accounts one payment may use. */
const MOST_PURSES = 5;

export const fits = (cost) => cost <= FITS;

/** The simulated transaction, ready to sign. When the cost doesn't fit, only a fee bump can send it. */
export function assemble(raw, sim) {
  const cost = BigInt(sim.minResourceFee);
  if (fits(cost + INCLUSION)) return rpc.assembleTransaction(raw, sim).build();
  // the SDK adds the resource fee to the fee field and refuses when it overflows, so set it after
  sim.transactionData.setResourceFee('0');
  const env = rpc.assembleTransaction(raw, sim).build().toEnvelope();
  env.value.tx.ext.value.resourceFee = cost;
  return new Transaction(env, raw.networkPassphrase);
}

/** The signed transaction inside a fee bump that `payer` pays for. */
export function wrap(signed, payer) {
  const bump = TransactionBuilder.buildFeeBumpTransaction(payer, INCLUSION.toString(), signed, signed.networkPassphrase);
  bump.sign(payer);
  return bump;
}

/** The network's answer when the account can't pay the fee. */
export const cannotPay = (sent) => sent.status === 'ERROR' && sent.errorResult?.result.type === 'txInsufficientBalance';

export async function friendbot(address) {
  const r = await fetch(`https://friendbot.stellar.org/?addr=${encodeURIComponent(address)}`);
  if (!r.ok) throw new Error(`Friendbot refused to fund an account (HTTP ${r.status})`);
}

/** The account that pays, kept for this run; never stored. */
let purse = null;

/** A throwaway testnet account that can pay `cost`. */
export async function payerFor(server, passphrase, cost) {
  const need = cost + 2n * INCLUSION;
  if (!purse || purse.left < need) purse = await fill(server, passphrase, need);
  purse.left -= need;
  return purse.key;
}

async function fill(server, passphrase, need) {
  const n = Number((need + PURSE - 1n) / PURSE);
  if (n > MOST_PURSES) throw new Error(`testnet asks ${Math.round(Number(need) / 1e7)} XLM for this, more than ${MOST_PURSES} Friendbot accounts hold`);
  const keys = Array.from({ length: n }, () => Keypair.random());
  await Promise.all(keys.map((k) => friendbot(k.publicKey())));
  const [key, ...others] = keys;
  if (others.length) {
    const t = new TransactionBuilder(await server.getAccount(key.publicKey()), { fee: INCLUSION.toString(), networkPassphrase: passphrase });
    for (const k of others) {
      t.addOperation(
        Operation.payment({ source: k.publicKey(), destination: key.publicKey(), asset: Asset.native(), amount: String(PURSE / 10_000_000n) }),
      );
    }
    const tx = t.setTimeout(60).build();
    tx.sign(...keys);
    const sent = await server.sendTransaction(tx);
    const done = await server.pollTransaction(sent.hash, { attempts: 30, sleepStrategy: () => 1000 });
    if (done.status !== rpc.Api.GetTransactionStatus.SUCCESS) throw new Error('could not gather testnet XLM for the fee');
  }
  return { key, left: PURSE * BigInt(n) };
}
