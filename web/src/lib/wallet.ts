// Ways to sign on testnet: a wallet the visitor already has (Varial through its own API; xBull,
// Albedo, Hana and Rabet through Stellar Wallets Kit modules), or a throwaway test wallet kept in
// this browser (nothing to install, funded by Friendbot, signs without prompts so the demo page can
// run the keeper itself).
import { Keypair, StrKey, TransactionBuilder } from '@stellar/stellar-sdk';
import { getAddress, getNetworkDetails, isAllowed, isConnected, requestAccess, signTransaction } from '@stellar/freighter-api';
import type { ModuleInterface } from '@creit.tech/stellar-wallets-kit/types';
import type { Signer } from './soroban';
import { TESTNET } from './config';

export type WalletId = 'freighter' | 'xbull' | 'albedo' | 'hana' | 'rabet';
export type Wallet = Signer & { kind: 'test' | WalletId; name: string };
export type WalletOption = {
  id: WalletId;
  name: string;
  url: string;
  /** Works in its own window, so there is nothing to install. */
  web: boolean;
};

/**
 * Wallets that can sign on Stellar testnet. LOBSTR is left out: it can't be told which network to
 * sign for, so it would sign a testnet transaction for mainnet.
 */
export const WALLETS: WalletOption[] = [
  // called Freighter until 2026; the id stays, because browsers that connected before remember it
  { id: 'freighter', name: 'Varial', url: 'https://varialwallet.com', web: false },
  { id: 'xbull', name: 'xBull', url: 'https://xbull.app', web: true },
  { id: 'albedo', name: 'Albedo', url: 'https://albedo.link', web: true },
  { id: 'hana', name: 'Hana', url: 'https://hanawallet.io', web: false },
  { id: 'rabet', name: 'Rabet', url: 'https://rabet.io', web: false },
];

const KEY = 'tripwire.testnet.wallet.v1';
const CHOICE = 'tripwire.wallet.choice.v1';
const ADDRESS = 'tripwire.wallet.address.v1';

/** Which wallet the site uses next time; a kit wallet's address is kept too (they share it only when asked). */
function remember(choice: 'test' | WalletId, address?: string) {
  localStorage.setItem(CHOICE, choice);
  if (address) localStorage.setItem(ADDRESS, address);
  else localStorage.removeItem(ADDRESS);
}

const WAIT_MS = 2500;
/** Extensions answer by message; when one isn't installed some calls never answer. */
const soon = <T,>(p: Promise<T>, fallback: T) =>
  Promise.race([p.catch(() => fallback), new Promise<T>((r) => setTimeout(() => r(fallback), WAIT_MS))]);

// ───────────── the test wallet ─────────────

function fromKeypair(kp: Keypair): Wallet {
  return {
    kind: 'test',
    name: 'Test wallet',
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

/** Use (or make) the test wallet on the guards page too, and remember that choice. */
export async function pickTestWallet(): Promise<Wallet> {
  const w = savedTestWallet() ?? (await createTestWallet());
  remember('test');
  return w;
}

// ───────────── Varial, called Freighter in its API ─────────────

function freighterWallet(address: string): Wallet {
  return {
    kind: 'freighter',
    name: 'Varial',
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
    throw new Error('Varial is on another network. Switch it to Testnet, then connect again.');
  }
}

async function connectFreighter(): Promise<Wallet> {
  const c = await soon(isConnected(), { isConnected: false });
  if (!c.isConnected) throw new WalletMissing(option('freighter'));
  const acc = await requestAccess();
  if (acc.error || !acc.address) throw new Error(acc.error ? String(acc.error.message ?? acc.error) : 'Varial did not share an address.');
  await onTestnet();
  return freighterWallet(acc.address);
}

/** Varial can tell, without a prompt, whether this site may still read the address. */
async function resumeFreighter(): Promise<Wallet | null> {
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

// ───────────── the other wallets, through Stellar Wallets Kit ─────────────

type KitId = Exclude<WalletId, 'freighter'>;

// One module per wallet, loaded the first time it is needed, so the page carries none of them.
const MODULES: Record<KitId, () => Promise<ModuleInterface>> = {
  xbull: () => import('@creit.tech/stellar-wallets-kit/modules/xbull').then((m) => new m.xBullModule()),
  albedo: () => import('@creit.tech/stellar-wallets-kit/modules/albedo').then((m) => new m.AlbedoModule()),
  hana: () => import('@creit.tech/stellar-wallets-kit/modules/hana').then((m) => new m.HanaModule()),
  rabet: () => import('@creit.tech/stellar-wallets-kit/modules/rabet').then((m) => new m.RabetModule()),
};
const loaded = new Map<KitId, Promise<ModuleInterface>>();

function kit(id: KitId) {
  let m = loaded.get(id);
  if (!m) {
    m = MODULES[id]();
    loaded.set(id, m);
    m.catch(() => loaded.delete(id)); // a failed download is tried again next time
  }
  return m;
}

/** The kit passes on what the wallet threw, often a plain { code, message }: make it an Error. */
const asError = (e: unknown) => (e instanceof Error ? e : new Error(String((e as { message?: unknown })?.message ?? e)));

/**
 * xBull and Albedo work in a window of their own, and they wait for ever when the browser blocks
 * that window (Albedo also when the visitor closes it). Watch the window they open, so the page
 * can say what happened instead of waiting for ever.
 */
async function watchWindow<T>(work: () => Promise<T>): Promise<T> {
  const open = window.open;
  let opened = false;
  let popup: Window | null = null;
  window.open = (...args: Parameters<typeof open>) => {
    opened = true;
    popup = open.apply(window, args);
    return popup;
  };
  let timer = 0;
  const watch = new Promise<never>((_, fail) => {
    let shutAt = 0;
    timer = window.setInterval(() => {
      if (!opened) return;
      if (!popup) return fail(new Error('Pop-up blocked: the browser did not open the wallet’s window.'));
      if (!popup.closed) return;
      // the wallets close their own window once they have answered: give that answer a moment to land
      shutAt ||= Date.now();
      if (Date.now() - shutAt > 1500) fail(new Error('The wallet’s window was closed before it answered.'));
    }, 300);
  });
  try {
    return await Promise.race([work(), watch]);
  } finally {
    clearInterval(timer);
    window.open = open;
  }
}

/** Asks a kit wallet for something, watching its window when it has one. */
async function ask<T>(o: WalletOption, work: () => Promise<T>): Promise<T> {
  try {
    return await (o.web ? watchWindow(work) : work());
  } catch (e) {
    throw asError(e);
  }
}

function kitWallet(o: WalletOption & { id: KitId }, address: string): Wallet {
  return {
    kind: o.id,
    name: o.name,
    address,
    sign: async (txXdr, passphrase) => {
      const m = await kit(o.id);
      const r = await ask(o, () => m.signTransaction(txXdr, { networkPassphrase: passphrase, address }));
      if (!r?.signedTxXdr) throw new Error(`${o.name} sent back no signed transaction.`);
      return r.signedTxXdr;
    },
  };
}

async function connectKit(o: WalletOption & { id: KitId }): Promise<Wallet> {
  const m = await kit(o.id);
  if (!(await soon(m.isAvailable(), false))) throw new WalletMissing(o);
  const { address } = await ask(o, () => m.getAddress());
  if (!StrKey.isValidEd25519PublicKey(address ?? '')) throw new Error(`${o.name} did not share an address.`);
  return kitWallet(o, address);
}

// ───────────── one way in for the page ─────────────

const option = (id: WalletId) => WALLETS.find((w) => w.id === id)!;
const isKit = (o: WalletOption): o is WalletOption & { id: KitId } => o.id !== 'freighter';

/**
 * Whether a wallet is here to use: an extension in this browser, or a web wallet (always). Asking
 * also loads its module, so a web wallet's window can open straight from the click that picks it
 * (browsers block windows opened long after a click).
 */
export async function installed(id: WalletId): Promise<boolean> {
  const o = option(id);
  if (!isKit(o)) return (await soon(isConnected(), { isConnected: false })).isConnected;
  const m = kit(o.id);
  if (o.web) return true;
  return soon(
    m.then((x) => x.isAvailable()),
    false,
  );
}

/** Asks the wallet for its address (it shows its own prompt) and remembers the choice. */
export async function connectWallet(id: WalletId): Promise<Wallet> {
  const o = option(id);
  const w = isKit(o) ? await connectKit(o) : await connectFreighter();
  remember(id, isKit(o) ? w.address : undefined);
  return w;
}

/** Reconnects without a prompt to the wallet this site used last, if it is still there. */
export async function resumeWallet(): Promise<Wallet | null> {
  const choice = localStorage.getItem(CHOICE);
  if (choice === 'test') return savedTestWallet();
  const o = WALLETS.find((w) => w.id === choice);
  if (!o) return null;
  if (!isKit(o)) return resumeFreighter();
  // the kit wallets only share an address when asked, so the page keeps the one they gave
  const address = localStorage.getItem(ADDRESS) ?? '';
  if (!StrKey.isValidEd25519PublicKey(address)) return null;
  if (!(await installed(o.id))) return null;
  return kitWallet(o, address);
}

/** Forget which wallet this site uses. The test key stays, so the demo keeps its guard. */
export function disconnect() {
  localStorage.removeItem(CHOICE);
  localStorage.removeItem(ADDRESS);
}

export class WalletMissing extends Error {
  constructor(readonly wallet: WalletOption) {
    super(`${wallet.name} is not in this browser.`);
  }
}
