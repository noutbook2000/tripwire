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

**Live:** https://tripwire-phi-three.vercel.app: a mainnet peg monitor, a testnet demo where you
break a peg yourself (no wallet or install needed), *Your guards*, where you guard coins on
testnet with Varial (formerly Freighter), xBull, Albedo, Hana, Rabet or a test wallet made in the
browser, and *Check a wallet*, which shows what a depeg would cost any mainnet wallet, read-only.

**Video (2:07):** https://youtu.be/Rpc2965WFuY: how it works, a crash in the live demo, a guard of
your own, the alerts on your phone, and what a depeg would cost a real mainnet wallet.

Stellar now carries many dollars: USDC, PYUSD, USDT0, USDe and more. Each one can
break. When USDC fell to about $0.88 in March 2023, most holders found out hours later. Tripwire
is for treasuries, payment companies with float, DAOs and anyone else who holds several
stablecoins and can't watch them around the clock.

## Check it in two minutes

Nothing to install and no wallet of your own. To run it on your machine, see [How to run](#how-to-run).

1. **Open [the site](https://tripwire-phi-three.vercel.app).** The prices are live from Stellar
   **mainnet**: the page simulates calls to the RedStone and Reflector oracle contracts and applies
   Tripwire's own rule (drop stale, missing and outlying feeds, take the median). Hover a price
   to see the feeds behind it.
2. **Click *Try the demo*, then *Guard 1,000 DUSD at 0.970*** (about 20 seconds). The red line
   is your trigger: to pick another, drag it or click a price on the scale first (0.900 to
   0.995), and the button follows. The page makes a throwaway testnet account, takes 1,000 DUSD
   from the faucet and creates a guard at your line. Each step says what to do next.
3. **Click *Make one source lie*** (optional). One of the three price sources now says $0.40.
   The median ignores it and nothing fires. *Put it back* resets it.
4. **Click *Crash the price to 0.930*** (under a minute). Two sources drop to $0.93 (or 3 cents
   under your line, if you drew it lower; the button says where): the guard arms, waits out its
   30-second window and fires through the real Soroswap pool. *See the swap on Stellar Expert*
   opens the transaction.
5. **Open *Your guards*** to use your own wallet: *Connect a wallet* and pick yours (switched to
   Testnet), or *Use a test wallet instead*. *Take 1,000 test DUSD*, then fill in one sentence: how much to
   guard, your line (type it, or drag or click on the scale), how long the price must stay under
   it, and under *Slippage, keeper tip, expiry* the rest. Sign once. The page shows each guard's
   state, where the price sits against your line, what you would get if it fired now (the
   contract's `preview`), *Run the keeper now* and *Cancel guard*, and where to get a push on
   your phone when it arms or fires.
6. **Open *Check a wallet*** and paste a Stellar mainnet address, or click *Try a large exchange
   wallet*. The page reads the wallet's stablecoins and their live prices and shows what a fall
   to 0.950, 0.900 or 0.870 would cost it, left alone and guarded at your line (drag it). Only
   what Stellar's pools would take right now counts as guarded. Nothing to sign.

The demo's three price sources are shared and open, so the last visitor may have left them
crashed. The demo says so, and *Guard* puts them back at $1.000.

Each promise on the site, and where to check it:

| Claim | Check |
| --- | --- |
| Your coins stay in your wallet until it fires | `create_guard` only sets a capped allowance ([78267fe1…](https://stellar.expert/explorer/testnet/tx/78267fe1af28d6d92e631f0d7f23eac8297c8b26da7090a93ed1662ac3e3a592)); coins move inside the firing transaction ([a97b970e…](https://stellar.expert/explorer/testnet/tx/a97b970ec906a2bebc41441bbc03a1763a7779897b448243151d7102b5160a16)); `cancel_guard` sets the allowance back to zero ([629b463c…](https://stellar.expert/explorer/testnet/tx/629b463cfd1f4cac87ac639d6021b13d4e2e384c7c60078cad75b6183dd6a118)). Tests `create_sets_a_capped_allowance_in_the_same_call`, `cancel_revokes_the_allowance`, `cancel_signed_earlier_still_lands_ledgers_later`. |
| One lying oracle can't set it off | *Make one source lie* above. Tests `one_lying_feed_is_dropped_as_an_outlier`, `one_rogue_feed_cannot_fire`, `stale_data_means_unsure_not_fire`, `a_lying_minority_can_neither_move_nor_stop_the_price` on 1,500 random cases, and `even_an_absurd_lie_cannot_stop_the_price`. |
| A fair price or no swap | The swap must return the oracle value minus your slippage limit, or it reverts and the guard stays armed. Tests `a_bad_pool_price_reverts_and_keeps_the_guard_armed` and `guards_fire_only_after_the_wait_and_never_below_the_floor` (120 random guards, 3,953 pokes); numbers in the [recorded run](docs/testnet-run.md). |
| A shallow pool doesn't trap a big guard | It sells the part the pool takes at that price and stays armed for the rest. On testnet a 3,000 DUSD guard with a 0.1% slippage limit left in 3 parts: [750](https://stellar.expert/explorer/testnet/tx/af74ec88a4fccda86f6084f163243f650f4d33e3f5eb1bcbd8d7918f8dd14a33), [1,125](https://stellar.expert/explorer/testnet/tx/0c936939108e750f4740fdea71f0b5f133a542c91935e1ef36406c068fc1fe43), [1,125](https://stellar.expert/explorer/testnet/tx/6ea6c869a93e68b86ccc88b6bee17c9d3513bc39adb01ffd685641daa9fd3160). Test `a_guard_too_big_for_the_pool_leaves_in_parts` runs the real Soroswap contracts, copied from testnet: 80,000 DUSD leave through a pool of about 100,000 in 13 parts as traders refill it, none under the floor. What the pools hold today: [Market depth](#market-depth). |
| Nobody can change your rules, not even us | Each guard keeps a copy of its oracle set; the router is fixed at deployment. Test `admin_changes_do_not_touch_existing_guards`. |
| No bot of your own to run | [The keeper](https://github.com/noutbook2000/tripwire/actions/workflows/keeper.yml) checks every live guard every 20 seconds in public runs, and anyone else may poke too. On the previous contract it armed a guard 30 seconds after the price fell and fired it after the 2-minute wait, with no page open ([256e33d9…](https://stellar.expert/explorer/testnet/tx/256e33d9590ab2f52ab2c2ea20f635c68afa9ff7763005196955e13e69095a13)); see [The keeper](#the-keeper). |

All 45 tests ([`contracts/tripwire/src/test.rs`](contracts/tripwire/src/test.rs), the random-input tests in
[`contracts/tripwire/tests/random.rs`](contracts/tripwire/tests/random.rs), the real-Soroswap ones in
[`contracts/tripwire/tests/soroswap.rs`](contracts/tripwire/tests/soroswap.rs) and the two demo contracts) run on every push: [![ci](https://github.com/noutbook2000/tripwire/actions/workflows/ci.yml/badge.svg)](https://github.com/noutbook2000/tripwire/actions/workflows/ci.yml)

## How it works

1. **Create a guard** (one signature): pick the coin to protect, the coin to flee into, a
   trigger price (say $0.97), a confirmation window, a slippage limit and a cap. Tripwire gets
   a capped, expiring allowance on that coin. Your funds stay in your wallet.
2. **Anyone can poke it.** `poke` reads every oracle in the guard's set, drops stale, missing
   and outlying readings, and takes the median of the rest. It needs a quorum of agreeing feeds.
   - price below the trigger: the guard is **armed**;
   - still below after the confirmation window: it **fires**;
   - back above: it is **disarmed**.
3. **Firing** pulls the coin (up to the cap and your balance), swaps it on Soroswap and sends the
   result to you, minus an optional tip for whoever fired it. The swap must return at least the
   oracle fair value minus your slippage limit. If the pool is too shallow for all of it, the
   guard tries a half, a quarter and so on, sells the first part that clears that floor and stays
   armed for the rest; if no part does, nothing happens.

```
holder wallet ──allowance──▶ Tripwire ──swap──▶ Soroswap pool
      ▲                         │  ▲
      └──── exit coin ──────────┘  └── median of SEP-40 feeds (Reflector, RedStone, ...)
```

### Safety properties

- **Non-custodial.** Coins move only inside the transaction that fires. Cancelling a guard sets
  the allowance back to zero.
- **One feed can't fire a guard, or stop one.** A broken, stale or lying oracle is dropped, and
  a quorum of agreeing feeds is required (tested: a feed at $0.40 next to two at $1.00 does
  nothing). A number no market could give (over $10^12 a unit) is dropped before any arithmetic.
- **Rules are frozen per guard.** A guard copies its oracle set when it is created; the admin's
  market list only applies to new guards. The swap router is fixed at deployment.
- **No jumping into another sinking ship.** It won't swap into an exit coin that is itself below
  the trigger.
- **Bounded execution.** Cap, slippage limit (max 10%), tip (max 1%) and allowance expiry are
  all set by the holder.

### Market depth

A guard can only save what somebody will buy. *Check a wallet* reads the pools live; this is what
one swap could sell on Stellar mainnet on Dec 24, 2026, within 1% of the oracle price:

| Coin | Deepest pool, all on Aquarius | Soroswap |
| --- | --- | --- |
| USDC | $4,330,000 (into PYUSD) | $71 |
| PYUSD | $3,470,000 (into USDC) | no pool |
| USDT0 | $756,000 (into USDC) | no pool |
| EURC | €1,190 (into USDC) | €39 |
| USDe | nothing | no pool |

Tripwire swaps through Soroswap, and on testnet that is enough. On mainnet the depth is on
[Aquarius](https://aqua.network), so a guard there needs Aquarius as its exchange first. That is
**not done yet**, and it comes before any mainnet deployment. In a real run on a coin everyone
sells at once and pools get thinner than this; selling in parts helps only as far as someone
refills them.

What can still go wrong, what is left over and how each rule is tested:
[docs/threat-model.md](docs/threat-model.md). The random tests found one bug there: in the first
contracts, a single feed reporting an absurd price (above $10^20) overflowed the outlier check and
stopped guards from firing while it stood. The current contract drops such a reading first.

## On testnet

The demo uses real Soroswap on testnet, two demo stablecoins with a public faucet and three
*open* demo price feeds, so anyone can simulate a depeg. The contract reads them through the
standard SEP-40 interface, exactly as it would read Reflector or RedStone on mainnet.

| Contract | Address |
| --- | --- |
| Tripwire | `CAJGXN4FBSPDQ4SMKAHEHMCAZZOOM3JF3HLJCCUBJ4OVRZSR6XOPG4EK` |
| DUSD (demo coin to protect) | `CBGPZ6LY5EUYZ4WBJG2TVEK3BKKSAXCBJJDDQ5IVV7C2F5MDY5DXHQHS` |
| SAFE (demo exit coin) | `CAL7KW5PGM4XK7K25JA67LEMFN3GYQ6IXB2JQO7532QHCLR3O3OXVRS6` |
| Demo feeds A, B, C | `CAY2PXJO…T3PD`, `CA76K3QK…6WTE`, `CD3ZGZL6…DLLI` |
| Soroswap router (testnet) | `CCJUD55AG6W5HAI5LRVNKAE5WDP5XGZBUDS5WNTIVDU7O264UZZE7BRD` |
| DUSD/SAFE Soroswap pair | `CDFVZYL4YA4PTWLVX24JKDQY32MAP2C2EURHOLO6ISTZZCTS3VKQ6U5M` |

The contract has no upgrade function, so each fix ships as a new contract on the same coins,
feeds and pool. Guards drawn on an earlier contract stay there; the site and the keeper follow
the current one.

- `CBIRTALRY3TCC6MZISAP34GZWWW4PASF3O6LAXMBRJLIMHSYN5FOG5Z7` (Dec 17–18): its `cancel_guard`
  revoked the allowance with the current ledger number, which no longer matched what the owner
  had signed by the time the network ran it, so cancelling failed on chain.
- `CA66RF2LO3BQETVOPJKVYUDYAWMXYY7IX4JFNMVLG2HGF4FZY5UU5XLZ` (Dec 18–19): one feed reporting an absurd price (above $10^20) overflowed the outlier
  check and stopped guards on that market from firing while it stood. Found by the random tests;
  see [docs/threat-model.md](docs/threat-model.md#fixed-since-the-first-contracts).
- `CBDHARQPLX4BSDVF65UDBPTH4W2QDHQ2IV6LHJ5UDIRRYVP3BCB2AFCL` (Dec 19–24): it sold the whole
  guard in one swap or nothing, so a guard bigger than the pool could take would not have got out.

Full list in [`deployments/testnet.json`](deployments/testnet.json). Recorded end-to-end runs
with transaction hashes are in [`docs/testnet-run.md`](docs/testnet-run.md).

To check that the deployed Tripwire is this code, build it and compare it with what the network
holds:

```bash
stellar contract build --package tripwire
stellar contract fetch --network testnet --id CAJGXN4FBSPDQ4SMKAHEHMCAZZOOM3JF3HLJCCUBJ4OVRZSR6XOPG4EK -o onchain.wasm
shasum -a 256 target/wasm32v1-none/release/tripwire.wasm onchain.wasm
```

On Dec 24, 2026 both were `7dd1cbb590b90ec03343793faecfc1a7bdd5076a9742f083f21ad4053c3404a8`
(stellar-cli 30.0.1, Rust 1.100.1; another compiler version may give a different hash).

## The web app

`web/` is a small React app with four pages.

- **Home**: live prices of USDC, PYUSD, USDT0, USDe and EURC, read straight from the RedStone
  and Reflector contracts on Stellar **mainnet** by simulation (read-only, no wallet, no fees),
  with the contract's own rule: stale, missing and outlying feeds are dropped and the median of
  the rest decides. Hover a price to see its sources.
- **Testnet demo** (`#/try`): one screen, three steps (your line, crash, out). The heading says
  what to do now and the one button names what it will do. A price scale runs down the room;
  set your red line on it (drag it or click a price; the price shows next to the pointer).
  *Guard 1,000 DUSD at …* makes a throwaway test wallet, takes 1,000 DUSD from the faucet and
  guards it at that line. *Crash the price to …* drops two of the three open price sources
  (feeds) under your line; the page acts as a keeper while it is open (the [keeper](#the-keeper)
  runs anyway), so you watch the guard arm, wait out its 30-second window and fire through the
  real Soroswap pool. *Make one source lie* moves only one source, which the median ignores.
  *Play again at …* swaps the SAFE back to DUSD through the same pool and starts over. You can
  also drag any source yourself.
- **Your guards** (`#/guards`): the app itself, with your own wallet. *Connect a wallet* lists
  the wallets that can sign on testnet: the extensions [Varial](https://varialwallet.com) (the
  list still shows its old name, Freighter), [Hana](https://hanawallet.io) and
  [Rabet](https://rabet.io) (switched to Testnet), and [xBull](https://wallet.xbull.app) and
  [Albedo](https://albedo.link), which open in a window of their own (allow pop-ups). The list
  says which ones are in this browser. Each wallet signs every transaction itself; the page never
  sees a key. Varial goes through its own API, the others through
  [Stellar Wallets Kit](https://github.com/Creit-Tech/Stellar-Wallets-Kit) modules, loaded only
  when the list opens. LOBSTR is left out: it can't be told which network to sign
  for. Or use a test wallet kept in this browser. Then:
  - your DUSD, SAFE and *Take 1,000 test DUSD* (once an hour);
  - one sentence to fill in: how much DUSD, your line from $0.900 to $0.995 (type it, or drag or
    click on the price scale), how long the price must stay under it (a menu: 30 s, 2 min,
    10 min), and under *Slippage, keeper tip, expiry* the slippage limit, the keeper tip and when
    the guard expires. One signature creates the guard and its allowance;
  - each live guard: *Watching*, *Under the line*, *Armed* with a countdown, or *Unsure* when the
    feeds disagree; the price against your line; what you would get if it fired now, and what is
    already sold when it goes in parts; *Run the keeper now* and *Cancel guard*;
  - alerts: a link to your topic on [ntfy](https://ntfy.sh), where the keeper posts a push for
    each event of your guards ([Alerts](#alerts));
  - past guards with what they swapped (*Your guards*), and the contract's recent events
    (*Everyone*).
- **Check a wallet** (`#/check`): paste any Stellar address (a muxed `M…` one counts as its
  base account). One Horizon request lists its trustlines; each is matched to a watched
  stablecoin by contract address, derived from the asset's code and issuer, so a look-alike asset
  with the same code never counts. With the home page's live prices, the page shows what the
  wallet holds and what a fall to 0.950, 0.900 or 0.870 would cost it, left alone and guarded at
  your line. It assumes the guard swaps near the line (a sudden gap swaps lower) and counts as
  guarded only what one swap could sell now within 1%, worked out from the reserves of the deepest
  Aquarius and Soroswap pools ([`web/src/lib/depth.ts`](web/src/lib/depth.ts)); the page also says
  how much of that Soroswap alone would take.
  Mainnet and read-only: nothing to sign or connect. *Try a large exchange wallet* checks an
  address labelled as an exchange in Stellar Expert's directory, for anyone without a mainnet
  wallet.

The hosted copy is built by Vercel from the repository root (`vercel.json`) on every push to
`main`. To run it locally, see [How to run](#how-to-run).

## The keeper

A guard only moves when someone calls `poke`. Anyone may, and the contract pays them the tip set
in the guard. [`keeper/keeper.mjs`](keeper/keeper.mjs) is that someone:

- it lists every live guard, checks the price once per oracle set, simulates `poke` for the guards
  below their line and sends a transaction only when it changes something (armed, fired, sold a
  part, disarmed);
- it holds no key: the first time it has something to send it makes a fresh testnet account and
  has Friendbot fund it (or it signs with `KEEPER_SECRET` if you set one);
- [GitHub Actions](.github/workflows/keeper.yml) runs it so guards fire with the site closed.
  GitHub treats the five-minute schedule as best effort and starts a run every 40 to 60 minutes,
  so each run watches for 55 minutes, one pass every 20 seconds, and the next one queues behind
  it;
- it also tends the demo pool every 10 minutes ([`keeper/demo-pool.mjs`](keeper/demo-pool.mjs)). The demo's prices
  are set by hand, but its Soroswap pool is real, and every demo guard that fires sells DUSD into
  it. Left alone, a DUSD would buy less and less SAFE until the pool paid less than the guard's
  floor and Tripwire sold smaller parts, then nothing (as it should). So when a DUSD buys more than 1% away from
  one SAFE, the keeper takes coins from the demo faucet and swaps them the other way. A real
  market needs none of this. First run, Dec 18: the pool had drifted to 0.945 SAFE per DUSD and
  three runs put it back to 1.000 ([ee90fe02…](https://stellar.expert/explorer/testnet/tx/ee90fe028942de5544444ec3b7f0cb653b097d39dc6f466040e34c6babb3d8e9),
  [aa6b932e…](https://stellar.expert/explorer/testnet/tx/aa6b932e9f065c4bd1c47b946027c80915ab5d71010c67031887b53c9b6cfe96),
  [43372360…](https://stellar.expert/explorer/testnet/tx/43372360bb81c91d25d33bb4e9e2e79c000b0396585293e5b5ddef6d071d54d7));
- and it keeps the demo's prices from going stale ([`keeper/demo-feeds.mjs`](keeper/demo-feeds.mjs)). A
  guard trusts a reading for three days, so after three quiet days the demo coins would have no
  price and no guard could arm. When nobody has set a demo coin for two days, the keeper puts its
  three feeds back to 1.000; when only some of them are that old, it posts their own last price
  again, so whatever a visitor left (one source lying, a crash) stays as it was;
- and it tells owners what happened ([Alerts](#alerts)).

### Alerts

After each pass the keeper reads Tripwire's new events and posts each one as a push through
[ntfy](https://ntfy.sh), a free push service with apps for Android and iOS and a web app, no
sign-up ([`keeper/alerts.mjs`](keeper/alerts.mjs)). Each owner has a topic, `tw-<address>`;
*Your guards* links to it. The messages read like this:

| Event | Push |
| --- | --- |
| `guard_created` | **Guard #21 drawn.** Watching DUSD with your line at 0.970, up to 1,000 DUSD. You will get a message here if it falls under. |
| `guard_armed` | **Guard #20 armed: DUSD at 0.950.** DUSD is under your line at 0.970. If it stays under for 2 min, Tripwire swaps it into SAFE. |
| `guard_disarmed` | **Guard #20 stood down.** DUSD is back at 0.990, above your line at 0.970. Still watching. |
| `guard_fired` | **Guard #20 fired.** 1,000 DUSD swapped for 986.18 SAFE at 0.950, sent to your wallet. |
| `guard_fired`, some left | **Guard #20 sold a part.** 500 DUSD swapped for 471.03 SAFE at 0.950, sent to your wallet. The pool can't take the other 500 DUSD at a fair price yet: they go as it refills, or stay yours if DUSD comes back over your line. |
| `guard_cancelled` | **Guard #21 cancelled.** Tripwire can no longer move your DUSD: the allowance is back to zero. |

Armed and fired go out at high priority. Tapping a push opens its transaction on Stellar Expert.
The keeper keeps no state between runs: each run starts 15 minutes back and skips any event
whose push is already on the topic (ntfy keeps messages for 12 hours).

ntfy.sh topics are public. Anyone who knows your address can read your alerts (the same events
are public on chain anyway), and anyone can post to your topic. So treat a push as a reason to
look, not as proof: open its transaction before you act on it. The guard itself never depends on
alerts; it fires whether you read them or not.

On the previous contract (`CBDHARQP…AFCL`), with no page open (Dec 19, 2026): guard #4 (1,000 DUSD at 0.970, a
2-minute wait) was drawn on the site at 20:09 UTC ([86485e2d…](https://stellar.expert/explorer/testnet/tx/86485e2dc1349d583847116c4967848d7d95f90a778b28c2891df78e58b19c15)).
At 20:36:06 feeds A and B were set to $0.93. The keeper's account for that run (`GB3V…QKG6`,
funded by Friendbot at 20:36:31) armed the guard on its first pass, at 20:36:36
([48ca0e11…](https://stellar.expert/explorer/testnet/tx/48ca0e113acb65cece9d28fa226a73ce7eaaba724453ece6e513da60bfb261f3)), and fired it at 20:38:46, once the wait was over: 1,000 DUSD
for 995.71 SAFE ([256e33d9…](https://stellar.expert/explorer/testnet/tx/256e33d9590ab2f52ab2c2ea20f635c68afa9ff7763005196955e13e69095a13)). The owner's alert topic got
"armed" and "fired" within two seconds of each. Then the feeds went back to $1.00.

A recorded run with no page open (Dec 18, 2026, on the first contract): feeds A and B set to $0.93, then the keeper
armed guards #7 and #8 ([7071de41…](https://stellar.expert/explorer/testnet/tx/7071de41669b45992ab7003bba0801103489fc43f1e8eba9120350cab4154346),
[5611dc3f…](https://stellar.expert/explorer/testnet/tx/5611dc3faa397db2e1153ea70abb8b4204cce487d7a05369b4d02543dfec4ada)) and fired both
after their 30-second window ([04653289…](https://stellar.expert/explorer/testnet/tx/046532896f4afcc2077cf891312bcc92ea6d836f3dd0113ffc4e6b5c9b3d69a7),
[40696db2…](https://stellar.expert/explorer/testnet/tx/40696db24c45bccff180e15d5aead19c928562c7b82fd5c3bea4673cf13a0de5)). Guard #3 was
left armed, because its owner had no DUSD left to move; when the feeds came back to $1.00 the
keeper disarmed it ([37ecda60…](https://stellar.expert/explorer/testnet/tx/37ecda605607b0eb2d23f54cfdc9b70ba193aee8015d5e417530fe8cf72d0910)).

And on the second contract (`CA66RF2L…5XLZ`), with nobody watching (Dec 18, 2026): at 19:07 UTC a visitor crashed
the demo price, and two other visitors' guards, #7 (drawn at 12:41) and #10, were under their
line. The keeper's account for that run (`GBCI…FWFJ`, funded by Friendbot at 18:49:05, when the
scheduled run started) armed both ([df8f2d38…](https://stellar.expert/explorer/testnet/tx/df8f2d38825bee6641be91265314325915719af950acea2b8a6e899ccd1168c0),
[14a936ff…](https://stellar.expert/explorer/testnet/tx/14a936ff77a307ec99f12a0f0becdb63adf5a5756bd38d0b83dd646d43a3c53f)) and fired
both 50 seconds later: 1,000 DUSD for 948.00 SAFE ([4bb5f0cc…](https://stellar.expert/explorer/testnet/tx/4bb5f0cc67b1bb63b66badbbbecf1d3bcee898b791ef745aa9d915562062eaf2))
and 909 DUSD for 846.84 SAFE ([fe4f3346…](https://stellar.expert/explorer/testnet/tx/fe4f3346db74b8c8f745ad76124269baac1713cdf3d26010775a8597958f2908)).
The owners signed nothing after drawing their guards.

## How to run

No secrets and no `.env` file: everything talks to the public Stellar testnet RPC, and the home
page also reads public mainnet RPCs (read-only). By default the web app and the keeper use the
contracts already deployed on testnet ([`deployments/testnet.json`](deployments/testnet.json)).

| To | You need | Run |
| --- | --- | --- |
| start the web app (home, demo, your guards) | Node 22.12+ | `cd web && npm ci && npm run dev` |
| run the contract tests | Rust | `cargo test` |
| build the contracts | Rust with `wasm32v1-none`, [Stellar CLI](https://developers.stellar.org/docs/tools/cli) 30 | `stellar contract build` |
| run the keeper | Node 20+ | `cd keeper && npm ci && node keeper.mjs` |
| deploy your own copy | Rust, Stellar CLI 30, Python 3 | see [Your own deployment](#your-own-deployment) |

### Demo

```bash
cd web
npm ci
npm run dev        # http://localhost:5173, the same site as the live link
npm run build      # static site in web/dist
```

Open `http://localhost:5173/#/try` for the demo and follow [Check it in two minutes](#check-it-in-two-minutes),
or `http://localhost:5173/#/guards` for your own guards. The test wallet is kept in the
browser's local storage, per site; a wallet extension must be set to Testnet.

`web/.npmrc` turns install scripts off: the site needs none. `npm audit` lists advisories in
packages that Stellar Wallets Kit installs for its WalletConnect and HOT wallet modules; the site
imports neither module, and the built site contains none of their code.

### Contracts

```bash
cargo test                              # 45 tests: tripwire (27 unit, 5 random-input, 3 on real Soroswap), demo-oracle, demo-token
TRIPWIRE_CASES=3000 cargo test -p tripwire --test random --release   # a longer random run, about 4 min
stellar contract build                  # wasm in target/wasm32v1-none/release/
```

The same two commands and the web build run on every push ([`ci.yml`](.github/workflows/ci.yml)).
soroban-sdk 30 builds wasm only through the Stellar CLI, so plain `cargo build` for the wasm
target stops with a message saying so.

### Keeper

```bash
cd keeper
npm ci
node keeper.mjs            # one pass over all guards
node keeper.mjs --for 3300 # keep watching for 55 minutes, one pass every 20 seconds
node keeper.mjs --tend-demo-pool  # also keep the demo pool near one SAFE per DUSD
node keeper.mjs --tend-demo-feeds # also renew demo prices nobody has set for two days
node keeper.mjs --alerts          # also push each guard's events to its owner through ntfy
```

| Variable | Default | Meaning |
| --- | --- | --- |
| `KEEPER_SECRET` | not set | testnet secret key to sign with; if not set, the keeper makes a fresh account and has Friendbot fund it |
| `TRIPWIRE_RPC` | the RPC in `deployments/testnet.json` | Soroban RPC to use |
| `TRIPWIRE_NTFY` | `https://ntfy.sh` | ntfy server for `--alerts` (a self-hosted one works too) |

All three are optional. Never use a mainnet key here.

### Your own deployment

```bash
stellar keys generate tw-admin  --network testnet --fund
stellar keys generate tw-holder --network testnet --fund
stellar keys generate tw-keeper --network testnet --fund
scripts/deploy-testnet.sh               # builds and deploys your own copy; writes deployments/testnet.json
scripts/e2e-testnet.sh                  # guard → rogue feed ignored → depeg → armed → fired → cancel
scripts/e2e-parts-testnet.sh            # a guard too big for the pool: sells a part, the keeper sells the rest
```

`scripts/deploy-tripwire.sh` deploys only a new Tripwire contract onto the demo coins, feeds and
pool already in `deployments/testnet.json`. Tripwire has no upgrade function, on purpose (nobody
can change the rules under a live guard), so a fix to it ships as a new contract.

`deploy-testnet.sh` overwrites `deployments/testnet.json`, so the web app and the keeper then use
your copy (restart `npm run dev`). `git checkout deployments/testnet.json` goes back to the shared
one.

## Repository

```
contracts/tripwire      the guard: markets, guards, health, poke, fire
contracts/demo-oracle   open SEP-40 feed for the demo
contracts/demo-token    SEP-41 token with a public faucet for the demo
scripts/                deploy-testnet.sh, deploy-tripwire.sh, e2e-testnet.sh, e2e-parts-testnet.sh, soroswap-copy.mjs
deployments/            testnet addresses
web/                    monitor, testnet demo, your guards, wallet check (React, Vite, stellar-sdk, Stellar Wallets Kit)
keeper/                 pokes every live guard, sends alerts, tends the demo pool and prices; run by .github/workflows/keeper.yml
docs/                   threat model, recorded testnet run, pictures
AGENTS.md               how the code fits together, commands, rules that are easy to break
```

## License

MIT
