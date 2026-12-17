// Two ways to sign on testnet: a throwaway test wallet kept in this browser (nothing to install,
// funded by Friendbot), or Freighter switched to Testnet.
import { Keypair, TransactionBuilder } from '@stellar/stellar-sdk';
import { getNetworkDetails, isConnected, requestAccess, signTransaction } from '@stellar/freighter-api';
import type { Signer } from './soroban';
import { TESTNET } from './config';

export type WalletKind = 'test' | 'freighter';
export type Wallet = Signer & { kind: WalletKind };

const KEY = 'tripwire.testnet.wallet.v1';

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

export async function createTestWallet(): Promise<Wallet> {
  const kp = Keypair.random();
  const r = await fetch(`${TESTNET.friendbot}/?addr=${encodeURIComponent(kp.publicKey())}`);
  if (!r.ok) throw new Error('Friendbot could not fund the test wallet. Try again in a minute.');
  localStorage.setItem(KEY, kp.secret());
  return fromKeypair(kp);
}

export function forgetTestWallet() {
  localStorage.removeItem(KEY);
}

export async function connectFreighter(): Promise<Wallet> {
  const c = await isConnected();
  if (!c.isConnected) throw new Error('Freighter is not installed in this browser.');
  const acc = await requestAccess();
  if (acc.error || !acc.address) throw new Error(acc.error ? String(acc.error) : 'Freighter did not share an address.');
  const net = await getNetworkDetails();
  if (net.networkPassphrase !== TESTNET.passphrase) {
    throw new Error('Switch Freighter to Testnet, then connect again.');
  }
  const address = acc.address;
  return {
    kind: 'freighter',
    address,
    sign: async (txXdr, passphrase) => {
      const r = await signTransaction(txXdr, { networkPassphrase: passphrase, address });
      if (r.error) throw new Error(String(r.error));
      return r.signedTxXdr;
    },
  };
}
