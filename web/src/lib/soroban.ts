import {
  Account,
  Address,
  Contract,
  Keypair,
  nativeToScVal,
  rpc,
  scValToNative,
  TransactionBuilder,
  xdr,
} from '@stellar/stellar-sdk';

// ───────────── ScVal helpers ─────────────

export const sv = {
  addr: (a: string) => Address.fromString(a).toScVal(),
  i128: (v: bigint) => nativeToScVal(v, { type: 'i128' }),
  u64: (v: bigint | number) => nativeToScVal(BigInt(v), { type: 'u64' }),
  u32: (v: number) => nativeToScVal(v, { type: 'u32' }),
  sym: (s: string) => xdr.ScVal.scvSymbol(s),
  vec: (items: xdr.ScVal[]) => xdr.ScVal.scvVec(items),
  /** A contracttype struct: a map with symbol keys in sorted order. */
  struct: (fields: Record<string, xdr.ScVal>) =>
    xdr.ScVal.scvMap(
      Object.keys(fields)
        .sort()
        .map((k) => new xdr.ScMapEntry({ key: xdr.ScVal.scvSymbol(k), val: fields[k] })),
    ),
  /** SEP-40 Asset::Stellar(address) */
  stellarAsset: (a: string) => xdr.ScVal.scvVec([xdr.ScVal.scvSymbol('Stellar'), Address.fromString(a).toScVal()]),
  /** SEP-40 Asset::Other(symbol) */
  otherAsset: (s: string) => xdr.ScVal.scvVec([xdr.ScVal.scvSymbol('Other'), xdr.ScVal.scvSymbol(s)]),
};

// ───────────── reads ─────────────

/** A throwaway source account: simulation needs one but never checks it exists. */
const READER = new Account(Keypair.random().publicKey(), '0');

export class Chain {
  servers: rpc.Server[];
  private turn = 0;
  private active = 0;
  private waiting: (() => void)[] = [];
  constructor(
    urls: string[],
    public passphrase: string,
    private maxParallel = 4,
  ) {
    this.servers = urls.map((u) => new rpc.Server(u));
  }

  get server() {
    return this.servers[0];
  }

  /** Public RPCs rate-limit bursts: keep a few requests in flight and spread them over the servers. */
  private async slot<T>(fn: () => Promise<T>): Promise<T> {
    if (this.active >= this.maxParallel) await new Promise<void>((r) => this.waiting.push(r));
    this.active++;
    try {
      return await fn();
    } finally {
      this.active--;
      this.waiting.shift()?.();
    }
  }

  /** Simulates a call and returns the decoded result. Tries the next RPC on network errors. */
  read<T = unknown>(contractId: string, method: string, args: xdr.ScVal[] = [], source?: string): Promise<T> {
    return this.slot(() => this.readNow<T>(contractId, method, args, source));
  }

  private async readNow<T>(contractId: string, method: string, args: xdr.ScVal[], source?: string): Promise<T> {
    let lastErr: unknown;
    const start = this.turn++ % this.servers.length;
    const order = this.servers.map((_, i) => this.servers[(start + i) % this.servers.length]);
    for (const server of order) {
      try {
        const acct = source ? new Account(source, '0') : READER;
        const tx = new TransactionBuilder(acct, { fee: '100', networkPassphrase: this.passphrase })
          .addOperation(new Contract(contractId).call(method, ...args))
          .setTimeout(30)
          .build();
        const sim = await server.simulateTransaction(tx);
        if (rpc.Api.isSimulationError(sim)) throw new ContractError(sim.error);
        if (!sim.result) throw new Error('empty simulation result');
        return scValToNative(sim.result.retval) as T;
      } catch (e) {
        if (e instanceof ContractError) throw e;
        lastErr = e;
      }
    }
    throw lastErr;
  }
}

export class ContractError extends Error {
  code?: number;
  constructor(raw: string) {
    const m = raw.match(/Error\(Contract, #(\d+)\)/);
    super(raw);
    this.code = m ? Number(m[1]) : undefined;
  }
}

// ───────────── writes ─────────────

export type Signer = {
  address: string;
  sign: (txXdr: string, passphrase: string) => Promise<string>;
};

export type Sent = { hash: string; result: unknown };

export async function invoke(
  chain: Chain,
  signer: Signer,
  contractId: string,
  method: string,
  args: xdr.ScVal[],
): Promise<Sent> {
  const server = chain.server;
  const account = await server.getAccount(signer.address);
  const raw = new TransactionBuilder(account, { fee: '10000', networkPassphrase: chain.passphrase })
    .addOperation(new Contract(contractId).call(method, ...args))
    .setTimeout(120)
    .build();
  let prepared;
  try {
    prepared = await server.prepareTransaction(raw);
  } catch (e) {
    throw new ContractError(String((e as Error)?.message ?? e));
  }
  const signedXdr = await signer.sign(prepared.toXDR(), chain.passphrase);
  const signed = TransactionBuilder.fromXDR(signedXdr, chain.passphrase);
  const sent = await server.sendTransaction(signed);
  if (sent.status === 'ERROR' || sent.status === 'TRY_AGAIN_LATER') {
    throw new Error(`The network refused the transaction (${sent.status}). Try again in a few seconds.`);
  }
  const done = await server.pollTransaction(sent.hash, {
    attempts: 40,
    sleepStrategy: () => 1500,
  });
  if (done.status !== rpc.Api.GetTransactionStatus.SUCCESS) {
    throw new Error(`Transaction ${sent.hash.slice(0, 8)}… failed on chain (${done.status}).`);
  }
  const ret = 'returnValue' in done && done.returnValue ? scValToNative(done.returnValue) : undefined;
  return { hash: sent.hash, result: ret };
}

/** Like `read`, but simulated with a real source account (for calls that need its auth). */
export async function simulateAs<T = unknown>(
  chain: Chain,
  source: string,
  contractId: string,
  method: string,
  args: xdr.ScVal[],
): Promise<T> {
  return chain.read<T>(contractId, method, args, source);
}
