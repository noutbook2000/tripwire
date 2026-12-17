// A throwaway testnet wallet kept in this browser: nothing to install, funded by Friendbot,
// and it signs without prompts so the page can run the keeper.
import { Keypair, TransactionBuilder } from '@stellar/stellar-sdk';
import type { Signer } from './soroban';
import { TESTNET } from './config';

export type Wallet = Signer;

const KEY = 'tripwire.testnet.wallet.v1';

function fromKeypair(kp: Keypair): Wallet {
  return {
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
