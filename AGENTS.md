# AGENTS.md

Working notes for anyone, person or tool, who builds, tests or changes this repository. The
README explains the product; this file says how the code fits together and how to check a change.

## Commands

| What | Where | Command |
| --- | --- | --- |
| contract tests (60) | repo root | `cargo test` (a longer random run: `TRIPWIRE_CASES=3000 cargo test -p tripwire --test random --release`) |
| contract wasm | repo root | `stellar contract build` (Stellar CLI 30; plain `cargo build` for wasm is refused by soroban-sdk 30) |
| web app, dev | `web/` | `npm ci && npm run dev` (Node 22.12+) |
| web app, type check and build | `web/` | `npm run build` (`tsc -b && vite build`) |
| the March 2023 page against the contract | `web/` | `npm test` (Node 22.18+, which reads TypeScript) |
| keeper, one pass | `keeper/` | `npm ci && node keeper.mjs` |
| end-to-end on testnet | repo root | `scripts/e2e-testnet.sh`, then `scripts/e2e-parts-testnet.sh` and `scripts/e2e-aquarius-testnet.sh` (needs CLI identities `tw-holder`, `tw-keeper`) |

CI ([`.github/workflows/ci.yml`](.github/workflows/ci.yml)) runs the tests, the wasm build and a
clean web build on every push. A change is done when all three pass.

## Layout

```
contracts/tripwire/src/lib.rs    the guard contract: markets, guards, health, poke, fire
contracts/tripwire/src/test.rs   its tests
contracts/tripwire/tests/random.rs  random-input tests: the price rule against a plain model, liars, guards over many steps
contracts/tripwire/tests/soroswap.rs  guards on the real Soroswap contracts, from soroswap-testnet.txt (a copy of testnet entries)
contracts/tripwire/tests/mainnet.rs  guards on the real mainnet pools of Aquarius and Soroswap, from pools-mainnet.txt (a copy)
contracts/tripwire/tests/march.rs  guards through March 10-13, 2023, on real USDC prices; writes and checks usdc-march-2023-guards.txt
contracts/tripwire/tests/common/router.rs  the mock router of the unit, random and March tests, with Soroswap's auth flow
contracts/tripwire/tests/common/aquarius.rs  the mock Aquarius router and pool: may be paused, pay short, run dry
contracts/demo-oracle            open SEP-40 feed (anyone may set a price) for the demo
contracts/demo-token             SEP-41 token with a public faucet (1,000 an hour) for the demo
deployments/testnet.json         every testnet address; the web app and the keeper import it
scripts/                         deploy-testnet.sh (all), deploy-tripwire.sh (contract only), e2e-testnet.sh,
                                 e2e-parts-testnet.sh, e2e-aquarius-testnet.sh, aquarius-pool.sh (opens the demo's
                                 Aquarius pool; once),
                                 soroswap-copy.mjs and pools-copy.mjs (make soroswap-testnet.txt and
                                 pools-mainnet.txt again; read-only),
                                 usdc-march-2023.mjs (makes the March 2023 prices again from public trade history)
keeper/keeper.mjs                pokes every live guard; .github/workflows/keeper.yml runs it in 55-minute watches
keeper/demo-pool.mjs             keeps the demo DUSD/SAFE pool near 1:1 (--tend-demo-pool)
keeper/demo-feeds.mjs            renews demo prices nobody has set for two days (--tend-demo-feeds)
keeper/alerts.mjs                pushes each guard event to ntfy topic tw-<owner> (--alerts)
keeper/chain.mjs                 the keeper's testnet account, reads by simulation, sends
keeper/pay.mjs                   pays for a send that costs more than one transaction's fee field can say
web/src/lib/soroban.ts           simulate, prepare, sign, send, poll
web/src/lib/pay.ts               the same for the site: a fee bump paid by a throwaway Friendbot account
web/src/lib/tripwire.ts          every contract call the site makes, events, error messages
web/src/lib/wallet.ts            Freighter, the kit wallets (xBull, Albedo, Hana, Rabet) and the browser test wallet, behind one Signer
web/src/lib/alerts.ts            the owner's ntfy topic and link (the keeper posts, the page only links)
web/src/lib/mainnet.ts           read-only mainnet prices (RedStone, Reflector) by simulation; a wallet's stablecoins (Horizon)
web/src/lib/depth.ts             what one swap could sell on mainnet now, from the reserves of the deepest pools
web/src/lib/march.ts             the price rule and `poke` again, for the March 2023 page
web/src/data/                    USDC's trades of March 10-13, 2023, and what the contract does with them
web/src/screens/                 Home (monitor), Try (demo, #/try), Guards (your guards, #/guards), Check (a mainnet wallet, #/check),
                                 March (the night USDC broke, #/march-2023)
web/src/components/Wire.tsx      the red string drawn across the pages
web/src/components/Chrome.tsx    app bar, toast, Choice (a word that opens a short list), Menu (the wallet list)
docs/threat-model.md             threats, what stops each, what is left over, known limits, fixes
```

## The contract in one page

- `create_guard(owner, p)`: one owner signature stores the guard and sets a capped, expiring
  SEP-41 allowance on the watched coin. One live guard per owner and coin (`GuardExists`).
- `poke(id, keeper)`: anyone. Healthy, Unsure, Armed, Waiting, Disarmed, Fired or FiredPart. Firing
  picks the amount and the place: all of it, or the biggest of a half, a quarter … that Soroswap or
  one of the guard's Aquarius pools takes at the floor, wherever it pays most. Then `transfer_from`,
  the swap with the coins coming back to Tripwire (its nested transfer is pre-authorized with
  `authorize_as_current_contract`, which covers only the next call), and the owner and the keeper's
  tip are paid. After a part the guard stays Armed; `outcome` holds the
  totals so far, so a guard with an outcome is not always done: look at `state`.
- A guard names up to two Aquarius pools when it is made (`pools`), and the Aquarius router must know
  each as a pool of its two coins (`BadPool`). They are not looked up when it fires.
- `cancel_guard(id)`: owner only; sets the allowance back to zero.
- `preview(id)`, `health(token)`, `guards_of(owner)`: read-only, used by the site and the keeper.
- Prices: the median of a guard's SEP-40 feeds after dropping stale, missing and outlying ones,
  with a quorum. Values are scaled to 14 decimals.
- Error codes are the `Error` enum in `lib.rs` (1 `UnknownMarket` … 16 `BadPool`);
  `explain()` in `web/src/lib/tripwire.ts` turns them into sentences.

## Rules that are easy to break

- **Testnet only.** Nothing here writes to mainnet; mainnet is only read, by simulation. Never put
  a mainnet key in `KEEPER_SECRET` or anywhere else.
- **No upgrade function, on purpose.** Nobody can change the rules under a live guard. A
  contract fix ships as a new contract: `scripts/deploy-tripwire.sh` deploys it onto the existing
  demo coins, feeds and pool and rewrites `deployments/testnet.json`.
- **Nested calls an owner signs must not depend on the ledger.** The wallet signs the whole call
  tree when it prepares the transaction; the network runs it a few ledgers later. An argument
  read from `env.ledger()` inside such a call no longer matches and the transaction fails
  (test `cancel_signed_earlier_still_lands_ledgers_later`).
- **The demo feeds are shared.** Anyone can move them and everyone on the demo sees it. Scripts
  that move them put them back to $1.00. A guard trusts a reading for three days; the keeper's
  `--tend-demo-feeds` renews any demo price nobody has set for two days.
- **The demo pool drifts.** Every demo fire sells DUSD into the DUSD/SAFE pool. The keeper's
  `--tend-demo-pool` swaps faucet coins back when it is more than 1% off; without it, demo guards
  start to sell in parts and then revert with `SwapShort` (#15) once the pool pays less than the
  guard's floor.
- **The contract picks the size of a part, never the keeper.** `poke` takes no amount, so nobody can
  choose to sell someone's coins in crumbs. The quote only picks the size: what the swap really
  paid is checked against the floor afterwards.
- **A pool is asked as little as possible.** An Aquarius pool with price ranges can cost 90 million
  instructions to ask once, of the 400 million a transaction may use. So `part_now` asks about five
  sizes at most, and never about more than the pool holds. Measure with `tests/mainnet.rs` after
  any change there.
- **An Aquarius pool can take less than it is given** and return the rest to the caller. `takes` asks
  first and offers only that; whatever still comes back goes to the owner inside `fire`.
- **The pools in `depth.ts` are a list.** It names the pools with real money in them on Dec 24, 2026;
  a new deep pool has to be added by hand. Its formulas match the pools' own `estimate_swap`
  within 0.01%.
- **Alerts are a courtesy, not a source of truth.** ntfy.sh topics are public and anyone can post
  to one, so every alert links its transaction and nothing reads alerts back. ntfy.sh refuses
  posts that carry a browser `Origin` (HTTP 403), so only the keeper posts; the page only links.
- **The price rule has three descriptions.** `health_of` in `lib.rs`, `model()` in
  `tests/random.rs` and `lib/march.ts` on the site must agree; a change to one needs the same change
  to the others (then write the March answers again, see `tests/march.rs`), and to
  `docs/threat-model.md` if it moves a limit.
- **Testnet can get dear.** When testnet's state outgrows its target, rent climbs thousands of
  times (on Dec 22, 2026 a guard cost hundreds of XLM; two days later, 0.12 again). A transaction's own fee field ends at
  about 429 XLM, so above that, or when the signer can't pay, `pay.ts` and `keeper/pay.mjs` put the
  signed transaction into a fee bump paid by a throwaway Friendbot account. Keep the two in step.
- **Guard ids are a shared counter.** `create_guard` names a few ids after its own in the
  footprint (`spareIds`), so guards drawn at the same moment don't fail.
- **Oracle numbers are hostile.** A feed may send any i128. `health_of` drops a reading above
  `MAX_PRICE` before it touches any arithmetic; keep every new sum or product behind that check
  (an unchecked `dev * 10_000` once let one absurd reading stop every guard on its market).
- **Wallet modules load on demand.** Import Stellar Wallets Kit modules one at a time
  (`@creit.tech/stellar-wallets-kit/modules/<name>`) and only through `import()` in `wallet.ts`;
  the package root pulls in the kit's own modal and every wallet. The kit also installs packages
  for WalletConnect, HOT, Ledger and Trezor, which `npm audit` flags; none is imported, so none
  reaches the built site (look in `web/dist/assets` after a change). Install scripts are off in
  `web/.npmrc`. xBull and Albedo work in their own window and never answer when it is blocked
  or closed, so `watchWindow` in `wallet.ts` watches it and fails the call instead.
- **No secrets in the repository.** No `.env` is needed to run anything. The keeper funds a fresh
  testnet account through Friendbot when `KEEPER_SECRET` is not set.
