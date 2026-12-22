// Paying for a transaction when testnet is dear.
//
// Soroban charges rent for what a transaction stores, and the price climbs steeply once a network's
// state outgrows its target. Testnet passed its target on Dec 22, 2026: drawing a guard went from
// under 0.1 XLM to hundreds. Two things break then. A transaction's own fee field is a uint32, so
// it can't say more than about 429 XLM; and a Friendbot account holds only 10,000.
//
// A fee bump solves both: its fee is an int64 and another account pays it. The visitor signs the
// same transaction once, as always, and a throwaway Friendbot account wraps it and pays.
import { Asset, Keypair, Operation, rpc, Transaction, TransactionBuilder, type FeeBumpTransaction } from '@stellar/stellar-sdk';
import type { Chain } from './soroban';
import { friendbot } from './wallet';

/** The offer for a place in the ledger, in stroops, on top of what the resources cost. */
export const INCLUSION = 10_000n;
/** The most a transaction's own fee field can say, in stroops. */
const FITS = 4_294_967_295n;
/** What one Friendbot account can hand over: 10,000 XLM less its reserve and small fees. */
const PURSE = 99_900_000_000n;
/** Friendbot accounts one payment may use. Past that the page says so instead of emptying the tap. */
const MOST_PURSES = 5;

export const fits = (cost: bigint) => cost <= FITS;

/** The simulated transaction, ready to sign. When the cost doesn't fit, only a fee bump can send it. */
export function assemble(raw: Transaction, sim: rpc.Api.SimulateTransactionSuccessResponse, resources: bigint): Transaction {
  const inField = fits(resources + INCLUSION);
  // the SDK adds the resource fee to the fee field and refuses when it overflows: set it after, then
  sim.transactionData.setResourceFee(inField ? resources.toString() : '0');
  if (inField) return rpc.assembleTransaction(raw, sim).build();
  const env = rpc.assembleTransaction(raw, sim).build().toEnvelope();
  if (env.type !== 'envelopeTypeTx' || env.value.tx.ext.type !== 'sorobanData') throw new Error('not a contract call');
  (env.value.tx.ext.value as { resourceFee: bigint }).resourceFee = resources;
  return new Transaction(env, raw.networkPassphrase);
}

/** The signed transaction inside a fee bump that `payer` pays for. */
export function wrap(signed: Transaction, payer: Keypair): FeeBumpTransaction {
  const bump = TransactionBuilder.buildFeeBumpTransaction(payer, INCLUSION.toString(), signed, signed.networkPassphrase);
  bump.sign(payer);
  return bump;
}

/** The network's answer when the account can't pay the fee. */
export const cannotPay = (sent: rpc.Api.SendTransactionResponse) =>
  sent.status === 'ERROR' && sent.errorResult?.result.type === 'txInsufficientBalance';

/** The account that pays, kept while this page is open; never stored. */
let purse: { key: Keypair; left: bigint } | null = null;

/** A throwaway testnet account that can pay `cost`. */
export async function payerFor(chain: Chain, cost: bigint): Promise<Keypair> {
  const need = cost + 2n * INCLUSION;
  if (!purse || purse.left < need) purse = await fill(chain, need);
  purse.left -= need;
  return purse.key;
}

async function fill(chain: Chain, need: bigint) {
  const n = Number((need + PURSE - 1n) / PURSE);
  if (n > MOST_PURSES) throw new TooDear(need);
  const keys = Array.from({ length: n }, () => Keypair.random());
  await Promise.all(keys.map((k) => friendbot(k.publicKey())));
  const [key, ...others] = keys;
  if (others.length) {
    const t = new TransactionBuilder(await chain.server.getAccount(key.publicKey()), {
      fee: INCLUSION.toString(),
      networkPassphrase: chain.passphrase,
    });
    for (const k of others) {
      t.addOperation(
        Operation.payment({ source: k.publicKey(), destination: key.publicKey(), asset: Asset.native(), amount: String(PURSE / 10_000_000n) }),
      );
    }
    const tx = t.setTimeout(60).build();
    tx.sign(...keys);
    const sent = await chain.server.sendTransaction(tx);
    const done = await chain.server.pollTransaction(sent.hash, { attempts: 30, sleepStrategy: () => 1000 });
    if (done.status !== rpc.Api.GetTransactionStatus.SUCCESS) throw new Error('Could not gather testnet XLM for the fee. Try again in a minute.');
  }
  return { key, left: PURSE * BigInt(n) };
}

export class TooDear extends Error {
  constructor(cost: bigint) {
    super(`Testnet is full right now and asks ${Math.round(Number(cost) / 1e7).toLocaleString('en-US')} XLM of play money for this. Try again later.`);
  }
}
