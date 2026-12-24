// Copies the mainnet entries a swap touches (the Aquarius router and both its pools of two pairs, Soroswap's
// router, factory and USDC/EURC pair, and the coins' own entries, with all their code) into a file,
// so a test can run Tripwire against the real pools, at their real depth, on this machine.
// Read-only: nothing is signed or sent.
//   node scripts/pools-copy.mjs contracts/tripwire/tests/pools-mainnet.txt
import fs from 'node:fs';
import { createRequire } from 'node:module';

const [outFile] = process.argv.slice(2);
const here = createRequire(new URL('../keeper/package.json', import.meta.url));
const { rpc, xdr, Account, Address, Asset, Contract, Networks, TransactionBuilder, nativeToScVal, scValToNative } =
  here('@stellar/stellar-sdk');
const RPC = 'https://soroban-rpc.mainnet.stellar.gateway.fm';
const server = new rpc.Server(RPC);
const NOBODY = 'GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF';

const SOROSWAP = 'CAG5LRYQ5JVEUI5TEID72EYOVX44TTUJT5BQR2J6J77FH65PCCFAJDDH';
const AQUARIUS = 'CBQDHNBFBZYE4MKPWBSJOPIYLW4SFSXAXUTSXJN76GNKYVYPCKWC6QUK';
const coin = (code, issuer) => ({ code, issuer, id: new Asset(code, issuer).contractId(Networks.PUBLIC) });
const USDC = coin('USDC', 'GA5ZSEJYB37JRC5AVCIA5MOP4RHTM335X2KGX3IHOJAPP5RE34K4KZVN');
const EURC = coin('EURC', 'GDHU6WRG4IEQXM5NZ4BMPKOXHW76MZM4Y2IEMFDVXBSDP6SJY4ITNPP2');
const PYUSD = coin('PYUSD', 'GDQE7IXJ4HUHV6RQHIUPRJSEZE4DRS5WY577O2FY6YQ5LVWZ7JZTU2V5');
/** The deep pool of each pair first. */
const SWAPS = [
  { from: PYUSD, to: USDC, pools: ['CDMH535JSD224YXPET3B4SJOLXTQQ24GRSCWACGYBKSH2DKFJYWI7SUW', 'CAPIOQNULTKVYOJT6X2W2XKGNIVUWZDY72Y42YG6HQKJ7DU7YTHIDQYX'] },
  { from: USDC, to: EURC, pools: ['CB37QM6EHVBDDNK7MAVQESV7WPLKV6G36TR7MHAOYWPZXLPQUWSDOK4E', 'CDTSE6RLRI7ZO25JSER6E4SQR4PHJJNONEGS5HDJ3Y6LAKECRZKYN5CA'] },
];

const addr = (a) => new Address(a).toScVal();
const num = (v, type) => nativeToScVal(v, { type });
const list = (...ids) => xdr.ScVal.scvVec(ids.map(addr));

async function call(contract, method, ...args) {
  const tx = new TransactionBuilder(new Account(NOBODY, '0'), { fee: '100', networkPassphrase: Networks.PUBLIC })
    .addOperation(new Contract(contract).call(method, ...args))
    .setTimeout(60)
    .build();
  const sim = await server.simulateTransaction(tx);
  if (sim.error) throw new Error(`${method}: ${sim.error}`);
  return sim;
}

const rawKey = (id) => Buffer.from(new Address(id).toBuffer());
const keys = new Set();
async function note(contract, method, ...args) {
  const sim = await call(contract, method, ...args);
  const data = sim.transactionData;
  for (const k of [...data.getReadOnly(), ...data.getReadWrite()]) keys.add(k.toXDR('base64'));
  return scValToNative(sim.result.retval);
}

// A swap can only be simulated for someone who has the coins, and each pool of a pair has some.
for (const { from, to, pools } of SWAPS) {
  const [a, b] = await note(pools[0], 'get_tokens');
  const at = [a, b].indexOf(from.id);
  const places = [num(at, 'u32'), num(1 - at, 'u32')];
  await note(AQUARIUS, 'get_pools', list(a, b));
  for (const [pool, seller] of [pools, [...pools].reverse()]) {
    await note(pool, 'get_is_killed_swap');
    // a little, and all the seller has: a pool with price ranges reads more of them for more coins
    for (const amount of [1_000_000_000n, await note(from.id, 'balance', addr(seller))]) {
      const pays = await note(pool, 'estimate_swap', ...places, num(amount, 'u128'));
      await note(pool, 'estimate_swap_strict_receive', ...places, num(pays, 'u128'));
      await note(pool, 'swap', addr(seller), ...places, num(amount, 'u128'), num(0n, 'u128'));
    }
  }
  await note(pools[0], 'get_privileged_addrs');
  for (const c of [a, b]) await note(c, 'decimals');
}
const path = list(USDC.id, EURC.id);
const pair = await note(SOROSWAP, 'router_pair_for', addr(USDC.id), addr(EURC.id));
await note(SOROSWAP, 'router_get_amounts_out', num(10_000_000n, 'i128'), path);
await note(SOROSWAP, 'swap_exact_tokens_for_tokens', num(10_000_000n, 'i128'), num(0n, 'i128'), path,
  addr(SWAPS[1].pools[0]), num(BigInt(Math.floor(Date.now() / 1000) + 600), 'u64'));

// the test mints coins for its guards, and a mint reads the issuer's account
for (const c of [USDC, EURC, PYUSD]) keys.add(Buffer.concat([Buffer.alloc(8), rawKey(c.issuer)]).toString('base64'));
const wanted = [...keys];
const entries = [];
let ledger = 0;
for (let i = 0; i < wanted.length; i += 20) {
  const r = await (
    await fetch(RPC, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'getLedgerEntries', params: { keys: wanted.slice(i, i + 20) } }),
    })
  ).json();
  if (!r.result) throw new Error(JSON.stringify(r.error));
  ledger = r.result.latestLedger;
  entries.push(...r.result.entries);
}
const lines = [
  `ledger ${ledger} ${Math.floor(Date.now() / 1000)}`,
  `soroswap ${SOROSWAP}`,
  `aquarius ${AQUARIUS}`,
  `pair ${pair}`,
  ...[USDC, EURC, PYUSD].map((c) => `coin ${c.code} ${c.id}`),
  ...SWAPS.flatMap((s) => s.pools.map((p) => `pool ${s.from.code} ${s.to.code} ${p}`)),
  ...entries.map((e) => `entry ${e.key} ${e.xdr}`),
];
const text = lines.join('\n') + '\n';
fs.writeFileSync(outFile, text);
console.log(`ledger ${ledger}: ${entries.length} of ${wanted.length} entries, ${text.length} bytes`);
