// Copies the testnet entries a swap touches (Soroswap's router, factory and pair, the demo coins and
// price feeds, with their code) into a file, so a test can run Tripwire against the real Soroswap
// contracts on this machine. Read-only: nothing is signed or sent.
//   node scripts/soroswap-copy.mjs contracts/tripwire/tests/soroswap-testnet.txt
import fs from 'node:fs';
import { createRequire } from 'node:module';

const [outFile] = process.argv.slice(2);
const here = createRequire(new URL('../keeper/package.json', import.meta.url));
const { rpc, xdr, Account, Address, Contract, TransactionBuilder, nativeToScVal } = here('@stellar/stellar-sdk');
const dep = JSON.parse(fs.readFileSync(new URL('../deployments/testnet.json', import.meta.url), 'utf8'));
const server = new rpc.Server(dep.rpc);
const NOBODY = 'GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF';

const addr = (a) => new Address(a).toScVal();
const i128 = (v) => nativeToScVal(v, { type: 'i128' });
const { DUSD, SAFE } = dep.tokens;

/** Every ledger key one call reads or writes. */
async function footprint(contract, method, ...args) {
  const tx = new TransactionBuilder(new Account(NOBODY, '0'), { fee: '100', networkPassphrase: dep.passphrase })
    .addOperation(new Contract(contract).call(method, ...args))
    .setTimeout(60)
    .build();
  const sim = await server.simulateTransaction(tx);
  if (sim.error) throw new Error(`${method}: ${sim.error}`);
  const data = sim.transactionData;
  return [...data.getReadOnly(), ...data.getReadWrite()].map((k) => k.toXDR('base64'));
}

const route = (a, b) => xdr.ScVal.scvVec([addr(a), addr(b)]);
const found = await Promise.all([
  footprint(dep.router, 'router_get_amounts_out', i128(10_000_000n), route(DUSD, SAFE)),
  footprint(dep.router, 'router_pair_for', addr(DUSD), addr(SAFE)),
  footprint(DUSD, 'balance', addr(dep.pair)),
  footprint(SAFE, 'balance', addr(dep.pair)),
  footprint(DUSD, 'decimals'),
  footprint(SAFE, 'decimals'),
  footprint(dep.tripwire, 'health', addr(DUSD)),
  footprint(dep.tripwire, 'health', addr(SAFE)),
]);
const own = new Address(dep.tripwire).toScAddress().toXDR('base64');
const keys = [...new Set(found.flat())].filter((k) => {
  const key = xdr.LedgerKey.fromXDR(k, 'base64');
  const contract = key.type === 'contractData' ? key.value.contract : null;
  return !contract || contract.toXDR('base64') !== own; // the test registers its own Tripwire
});

const r = await (
  await fetch(dep.rpc, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'getLedgerEntries', params: { keys } }),
  })
).json();
if (!r.result) throw new Error(JSON.stringify(r.error));
const { latestLedger, entries } = r.result;
const lines = [
  `ledger ${latestLedger} ${Math.floor(Date.now() / 1000)}`,
  `router ${dep.router}`,
  `pair ${dep.pair}`,
  `watch ${DUSD}`,
  `exit ${SAFE}`,
  ...dep.feeds.map((f) => `feed ${f}`),
  ...entries.map((e) => `entry ${e.key} ${e.xdr}`),
];
fs.writeFileSync(outFile, lines.join('\n') + '\n');
console.log(`ledger ${latestLedger}: ${entries.length} of ${keys.length} entries, ${fs.statSync(outFile).size} bytes`);
