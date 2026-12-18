// Two ways to sign on testnet: Freighter switched to Testnet (your own wallet), or a throwaway
// test wallet kept in this browser (nothing to install, funded by Friendbot, signs without
// prompts so the demo page can run the keeper itself).
import { Keypair, TransactionBuilder } from '@stellar/stellar-sdk';
import { getAddress, getNetworkDetails, isAllowed, isConnected, requestAccess, signTransaction } from '@stellar/freighter-api';
import type { Signer } from './soroban';
import { TESTNET } from './config';

export type WalletKind = 'test' | 'freighter';
export type Wallet = Signer & { kind: WalletKind };

const KEY = 'tripwire.testnet.wallet.v1';
const CHOICE = 'tripwire.wallet.choice.v1';

// ───────────── the test wallet ─────────────

function fromKeypair(kp: Keypair): Wallet {
  return {
    kind: 'test',
    address: kp.publicKey(),
    sign: async (txXdr, passphrase) => {
      const tx = TransactionBuilder.fromXDR(txXdr, passphrase);
      tx.sign(kp);
      return tx.toXDR();
    },
  };
}

/** The test wallet saved in this browser, if any. Testnet only. */
export function savedTestWallet(): Wallet | null {
  try {
    const s = localStorage.getItem(KEY);
    return s ? fromKeypair(Keypair.fromSecret(s)) : null;
  } catch {
    return null;
  }
}

/** Funds an address with testnet XLM. Free; Friendbot refuses an account that already exists. */
export async function friendbot(address: string) {
  const r = await fetch(`${TESTNET.friendbot}/?addr=${encodeURIComponent(address)}`);
  if (!r.ok) throw new Error('Friendbot could not fund this address. Try again in a minute.');
}

export async function createTestWallet(): Promise<Wallet> {
  const kp = Keypair.random();
  await friendbot(kp.publicKey());
  localStorage.setItem(KEY, kp.secret());
  return fromKeypair(kp);
}

// ───────────── Freighter ─────────────

const FREIGHTER_WAIT_MS = 2500;
/** The extension answers by message; when it isn't installed some calls never answer. */
const soon = <T,>(p: Promise<T>, fallback: T) =>
  Promise.race([p, new Promise<T>((r) => setTimeout(() => r(fallback), FREIGHTER_WAIT_MS))]);

function freighterWallet(address: string): Wallet {
  return {
    kind: 'freighter',
    address,
    sign: async (txXdr, passphrase) => {
      const r = await signTransaction(txXdr, { networkPassphrase: passphrase, address });
      if (r.error) throw new Error(String(r.error.message ?? r.error));
      return r.signedTxXdr;
    },
  };
}

async function onTestnet() {
  const net = await soon(getNetworkDetails(), null);
  if (!net || net.networkPassphrase !== TESTNET.passphrase) {
    throw new Error('Freighter is on another network. Switch it to Testnet, then connect again.');
  }
}

export async function connectFreighter(): Promise<Wallet> {
  const c = await soon(isConnected(), { isConnected: false });
  if (!c.isConnected) throw new FreighterMissing();
  const acc = await requestAccess();
  if (acc.error || !acc.address) throw new Error(acc.error ? String(acc.error.message ?? acc.error) : 'Freighter did not share an address.');
  await onTestnet();
  localStorage.setItem(CHOICE, 'freighter');
  return freighterWallet(acc.address);
}

/** Reconnects without a prompt when this site was connected before and Freighter still allows it. */
export async function resumeWallet(): Promise<Wallet | null> {
  const choice = localStorage.getItem(CHOICE);
  if (choice === 'test') return savedTestWallet();
  if (choice !== 'freighter') return null;
  try {
    if (!(await soon(isConnected(), { isConnected: false })).isConnected) return null;
    if (!(await soon(isAllowed(), { isAllowed: false })).isAllowed) return null;
    const a = await soon(getAddress(), { address: '' });
    if (!a.address) return null;
    await onTestnet();
    return freighterWallet(a.address);
  } catch {
    return null;
  }
}

/** Use (or make) the test wallet on the guards page too, and remember that choice. */
export async function pickTestWallet(): Promise<Wallet> {
  const w = savedTestWallet() ?? (await createTestWallet());
  localStorage.setItem(CHOICE, 'test');
  return w;
}

/** Forget which wallet this site uses. The test key stays, so the demo keeps its guard. */
export function disconnect() {
  localStorage.removeItem(CHOICE);
}

export class FreighterMissing extends Error {
  constructor() {
    super('Freighter is not installed in this browser.');
  }
}
