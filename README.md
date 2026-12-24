# Tripwire

[![ci](https://github.com/noutbook2000/tripwire/actions/workflows/ci.yml/badge.svg)](https://github.com/noutbook2000/tripwire/actions/workflows/ci.yml) [![keeper](https://github.com/noutbook2000/tripwire/actions/workflows/keeper.yml/badge.svg)](https://github.com/noutbook2000/tripwire/actions/workflows/keeper.yml)

**A depeg guard for stablecoin holders on Stellar.** Keep your dollars in your own wallet.
If one of them loses its peg, Tripwire swaps it for a coin you trust, at a price checked
against several independent oracles. No custody, no bot you have to run, no one who can
change your rules after you set them.

<p>
  <a href="https://tripwire-phi-three.vercel.app"><img src="docs/img/home.jpg" width="49%" alt="Home: live mainnet stablecoin prices hanging over a red line at 0.970"></a>
  <a href="https://tripwire-phi-three.vercel.app/#/guards"><img src="docs/img/guards.jpg" width="49%" alt="Your guards: one sentence to fill in, and your red line on a price scale"></a>
</p>

**Live:** https://tripwire-phi-three.vercel.app (nothing to install, no wallet needed)  
**Video (2:07):** https://youtu.be/Rpc2965WFuY

Stellar now carries many dollars: USDC, PYUSD, USDT0, USDe and more. Each one can break. Tripwire
is for treasuries, payment companies with float, DAOs and anyone else who holds several stablecoins
and can't watch them around the clock.

## The night USDC broke

On Saturday, March 11, 2023, USDC fell to $0.856 by 08:01 UTC. We ran the contract through those
days, minute by minute, on the real trades of Kraken, Bitstamp and Bitfinex. A guard at $0.970 with
a 2-minute wait fires at 04:45, at $0.953, more than three hours before the bottom. With a 1%
slippage limit, every $1,000 leaves as at least $943.

USDC was back at $0.996 by Monday night, so that time the guard would have cost about $53 per
$1,000. That is the price of insurance: on Saturday nobody knew how it would end.

[Watch it and drag the line yourself](https://tripwire-phi-three.vercel.app/#/march-2023), or run it:
`cargo test -p tripwire --test march` ([the test](contracts/tripwire/tests/march.rs),
[the prices](web/src/data/usdc-march-2023.txt), [how they were collected](scripts/usdc-march-2023.mjs)).
There was no Soroban pool in 2023, so the test's pool is a stand-in that pays 0.5% under the oracles.

## Check it in two minutes

1. **Open [the site](https://tripwire-phi-three.vercel.app).** The prices are live from the RedStone
   and Reflector contracts on Stellar **mainnet**. Hover one to see the feeds behind it.
2. **Click *Try the demo*, then *Guard 1,000 DUSD at 0.970*** (about 20 seconds). The page makes a
   throwaway testnet account, takes test dollars from the faucet and draws the guard. Drag the red
   line first if you want another price.
3. **Click *Make one source lie*.** One of three price sources now says $0.40. Nothing fires.
4. **Click *Crash the price to 0.930*** (under a minute). The guard arms, waits out its 30 seconds
   and swaps through the real Soroswap pool. *See the swap on Stellar Expert* opens the transaction.
5. **Open *Your guards*** to do it with your own wallet on testnet: Varial (formerly Freighter),
   xBull, Albedo, Hana, Rabet, or a test wallet made in the browser.
6. **Open *Check a wallet*** and click *Try a large exchange wallet*: what a depeg would cost a real
   mainnet wallet, and how much of it the pools would let a guard save today. Read-only.

The demo's price sources are shared and open, so the last visitor may have left them crashed. The
demo says so, and *Guard* puts them back at $1.000. What every page does: [docs/site.md](docs/site.md).

## Claims and proof

| Claim | Check |
| --- | --- |
| Your coins stay in your wallet until it fires | `create_guard` only sets a capped allowance ([78267fe1…](https://stellar.expert/explorer/testnet/tx/78267fe1af28d6d92e631f0d7f23eac8297c8b26da7090a93ed1662ac3e3a592)); coins move inside the firing transaction ([a97b970e…](https://stellar.expert/explorer/testnet/tx/a97b970ec906a2bebc41441bbc03a1763a7779897b448243151d7102b5160a16)); `cancel_guard` sets the allowance back to zero ([629b463c…](https://stellar.expert/explorer/testnet/tx/629b463cfd1f4cac87ac639d6021b13d4e2e384c7c60078cad75b6183dd6a118)). Tests `create_sets_a_capped_allowance_in_the_same_call`, `cancel_revokes_the_allowance`. |
| One lying oracle can't set it off, or stop it | Step 3 above. Tests `one_rogue_feed_cannot_fire`, `stale_data_means_unsure_not_fire`, `a_lying_minority_can_neither_move_nor_stop_the_price` (1,500 random cases), `even_an_absurd_lie_cannot_stop_the_price`. |
| A fair price or no swap | The swap must return the oracle value minus your slippage limit, or it reverts and the guard stays armed. Tests `a_bad_pool_price_reverts_and_keeps_the_guard_armed`, `guards_fire_only_after_the_wait_and_never_below_the_floor` (120 random guards). |
| A shallow pool doesn't trap a big guard | It sells the part the pool takes at that price and stays armed for the rest: 3,000 DUSD left in 3 parts on testnet ([750](https://stellar.expert/explorer/testnet/tx/af74ec88a4fccda86f6084f163243f650f4d33e3f5eb1bcbd8d7918f8dd14a33), [1,125](https://stellar.expert/explorer/testnet/tx/0c936939108e750f4740fdea71f0b5f133a542c91935e1ef36406c068fc1fe43), [1,125](https://stellar.expert/explorer/testnet/tx/6ea6c869a93e68b86ccc88b6bee17c9d3513bc39adb01ffd685641daa9fd3160)). Test `a_guard_too_big_for_the_pool_leaves_in_parts` runs the real Soroswap contracts, copied from testnet. |
| It sells where the money is | It asks Soroswap and up to two Aquarius pools, and takes the best price. The tests run it on a copy of the real mainnet pools: 1,000,000 PYUSD leaves in one swap for 998,649 USDC, where Soroswap alone has no pool at all. Tests `a_million_pyusd_leaves_in_one_swap`, `a_guard_sells_far_more_with_aquarius_than_without`, `a_pool_aquarius_paused_is_passed_over` ([the tests](contracts/tripwire/tests/mainnet.rs)). |
| Nobody can change your rules, not even us | A guard copies its oracle set when it is created; the router is fixed; there is no upgrade function. Test `admin_changes_do_not_touch_existing_guards`. |
| No bot of your own to run | [The keeper](https://github.com/noutbook2000/tripwire/actions/workflows/keeper.yml) checks every live guard every 20 seconds in public runs, and anyone else may poke too. With no page open, it fired a guard on the previous contract ([256e33d9…](https://stellar.expert/explorer/testnet/tx/256e33d9590ab2f52ab2c2ea20f635c68afa9ff7763005196955e13e69095a13)). Recorded runs: [docs/keeper.md](docs/keeper.md#recorded-runs). |

All 60 tests run on every push. The full testnet run, step by step with its transactions:
[docs/testnet-run.md](docs/testnet-run.md). What can still go wrong: [docs/threat-model.md](docs/threat-model.md).

## How it works

1. **Create a guard** with one signature: the coin to protect, the coin to flee into, a trigger
   price, a waiting time, a slippage limit and a cap. Tripwire gets a capped, expiring allowance;
   the coins stay in your wallet.
2. **Anyone can poke it.** `poke` reads every oracle in the guard's set through the standard SEP-40
   interface, drops stale, missing and outlying readings, needs a quorum and takes the median. Below
   the trigger the guard is **armed**; still below after the wait, it **fires**; back above, it
   stands down.
3. **Firing** pulls the coin, swaps it on Soroswap or [Aquarius](https://aqua.network), whichever
   pays more, and sends you the result, minus an optional tip for whoever poked. If no pool takes all
   of it at a fair price, the guard sells a half, a quarter and so on, and stays armed for the rest.
   It never flees into a coin that is itself under the trigger.

```
holder wallet ──allowance──▶ Tripwire ──swap──▶ Soroswap or Aquarius pool
      ▲                         │  ▲
      └──── exit coin ──────────┘  └── median of SEP-40 feeds (Reflector, RedStone, ...)
```

The keeper also pushes a message to your phone when a guard arms or fires, through ntfy
([docs/keeper.md](docs/keeper.md#alerts)).

## What is real, and what is not yet

- **Real:** the contract, Soroswap's and Aquarius's own testnet contracts, the keeper, the mainnet prices, pool
  depth and wallet balances on the site, and the March 2023 trades.
- **Demo:** DUSD and SAFE are test coins with a public faucet, and their three price feeds are open,
  so that anyone can break the peg. The keeper keeps their pool near 1:1.
- **Not done yet:** an audit and mainnet. Tripwire has never moved a real dollar. What it would do
  with the real pools is tested on a copy of them.

### Market depth

A guard can only save what somebody will buy. This is what one swap could sell on Stellar mainnet on
Dec 24, 2026, within 1% of the oracle price (*Check a wallet* reads it live):

| Coin | Deepest pool, all on Aquarius | Soroswap |
| --- | --- | --- |
| USDC | $4,330,000 (into PYUSD) | $71 |
| PYUSD | $3,470,000 (into USDC) | no pool |
| USDT0 | $756,000 (into USDC) | no pool |
| EURC | €1,190 (into USDC) | €39 |
| USDe | nothing | no pool |

In a real run everyone sells at once and pools get thinner than this; selling in parts helps only as
far as someone refills them.

## On testnet

| Contract | Address |
| --- | --- |
| Tripwire | `CAJGXN4FBSPDQ4SMKAHEHMCAZZOOM3JF3HLJCCUBJ4OVRZSR6XOPG4EK` |
| DUSD (demo coin to protect) | `CBGPZ6LY5EUYZ4WBJG2TVEK3BKKSAXCBJJDDQ5IVV7C2F5MDY5DXHQHS` |
| SAFE (demo exit coin) | `CAL7KW5PGM4XK7K25JA67LEMFN3GYQ6IXB2JQO7532QHCLR3O3OXVRS6` |
| Demo feeds A, B, C | `CAY2PXJO…T3PD`, `CA76K3QK…6WTE`, `CD3ZGZL6…DLLI` |
| Soroswap router (testnet) | `CCJUD55AG6W5HAI5LRVNKAE5WDP5XGZBUDS5WNTIVDU7O264UZZE7BRD` |
| DUSD/SAFE Soroswap pair | `CDFVZYL4YA4PTWLVX24JKDQY32MAP2C2EURHOLO6ISTZZCTS3VKQ6U5M` |

Everything, with the earlier contracts and why each was replaced:
[docs/deployments.md](docs/deployments.md). To check that the deployed Tripwire is this code:

```bash
stellar contract build --package tripwire
stellar contract fetch --network testnet --id CAJGXN4FBSPDQ4SMKAHEHMCAZZOOM3JF3HLJCCUBJ4OVRZSR6XOPG4EK -o onchain.wasm
shasum -a 256 target/wasm32v1-none/release/tripwire.wasm onchain.wasm
```

On Dec 24, 2026 both were `7dd1cbb590b90ec03343793faecfc1a7bdd5076a9742f083f21ad4053c3404a8`
(stellar-cli 30.0.1, Rust 1.100.1; another compiler version may give a different hash).

## How to run

No secrets and no `.env` file. By default everything uses the contracts already on testnet
([`deployments/testnet.json`](deployments/testnet.json)).

| To | You need | Run |
| --- | --- | --- |
| start the site | Node 22.12+ | `cd web && npm ci && npm run dev`, then open http://localhost:5173 |
| run the contract tests (60) | Rust | `cargo test` |
| check the site's March 2023 page against the contract | Node 22.18+ | `cd web && npm test` |
| build the contracts | Rust with `wasm32v1-none`, [Stellar CLI](https://developers.stellar.org/docs/tools/cli) 30 | `stellar contract build` |
| run the keeper | Node 20+ | `cd keeper && npm ci && node keeper.mjs` ([options](docs/keeper.md#run-it-yourself)) |
| deploy your own copy | Rust, Stellar CLI 30, Python 3 | [docs/deployments.md](docs/deployments.md#your-own-deployment) |

`web/.npmrc` turns install scripts off: the site needs none. `npm audit` lists advisories in packages
that Stellar Wallets Kit installs for wallets this site doesn't use; none of their code is in the
built site.

## Repository

```
contracts/     tripwire (the guard), demo-oracle (open price feed), demo-token (test coin with a faucet)
web/           the site: React, Vite, stellar-sdk, Stellar Wallets Kit
keeper/        pokes every live guard, sends alerts, looks after the demo
scripts/       deployment, end-to-end runs on testnet, the March 2023 prices
docs/          threat model, testnet run, the keeper, the site, deployments
AGENTS.md      how the code fits together, commands, rules that are easy to break
```

## License

MIT
