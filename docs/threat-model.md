# Threat model

What could go wrong with a Tripwire guard, what stops it, what is left over, and where it is
tested. This covers the contract deployed on testnet
(`CBDHARQPLX4BSDVF65UDBPTH4W2QDHQ2IV6LHJ5UDIRRYVP3BCB2AFCL`), the keeper and the site. Nothing here
has been audited.

## What a guard may do

A guard is allowed exactly one thing: sell the watched coin into the exit coin, for its owner.
It may do that only when all of these hold:

- the median of its own oracle set has been under the owner's line for the whole wait;
- the exit coin's own price is not under that line;
- it moves no more than the smallest of the cap, the owner's balance and the allowance, and only
  before the allowance expires;
- the swap returns at least the oracle fair value minus the owner's slippage limit (10% at most;
  the site offers 1, 3 or 5%). Otherwise the whole transaction reverts and nothing moves;
- the exit coin goes to the owner, less the keeper's tip (1% at most; the site offers 0, 0.1 or
  0.5%).

Everything below is about keeping it to that.

## Threats

| Threat | What stops it | What is left over | Tested by |
| --- | --- | --- | --- |
| **One oracle lies** to set a guard off or to hold it back | The price is the median after dropping readings too far from the first median (`max_dev_bps`, 2% on testnet) and needs a quorum (2 of 3). | A majority of a guard's feeds lying together can fire it. Even then the swap pays the pool's price and must clear the floor, so the owner ends up in the exit coin at a market rate, less slippage and tip. | `a_lying_minority_can_neither_move_nor_stop_the_price` (1,500 random cases), `one_lying_feed_is_dropped_as_an_outlier`, `one_rogue_feed_cannot_fire` |
| **One oracle sends an absurd number** (up to the largest an i128 holds) to break the arithmetic and stop every guard on that market | A reading above a trillion dollars a unit (`MAX_PRICE`) is an outlier from the start, before any sum or product, so nothing in the price rule can overflow. | None known. The first contracts had this hole: see [Fixed since the first contracts](#fixed-since-the-first-contracts). | `even_an_absurd_lie_cannot_stop_the_price`, and absurd readings mixed into the random oracle sets and the random liars above |
| **Oracles go stale or down** in a crash | A reading older than `max_age` (3 days on testnet), dated more than 60 s ahead, missing, or from a call that fails, is not used. Without a quorum `poke` answers Unsure and does nothing. | This is a choice: no fresh price means no sale. A guard whose oracles all stop does not get its owner out. | `stale_missing_and_failing_feeds_never_count` (800 random cases), `stale_data_means_unsure_not_fire`, `a_broken_feed_counts_as_missing_not_as_a_failure` |
| **Feeds in other formats** (8 decimals, millisecond timestamps) read wrong | Every price is scaled to 14 decimals; a timestamp above 10^11 is read as milliseconds. | None known. | `health_matches_the_model_and_ignores_source_order` (sources of 0 to 18 decimals, seconds and milliseconds), `eight_decimals_and_millisecond_timestamps_are_normalized` |
| **Pool manipulation**: someone moves the Soroswap price, or sandwiches the firing transaction | The swap's floor comes from the oracles, not from the pool: fair value minus the slippage limit. Below it the transaction reverts and the guard stays armed for the next poke. | An attacker can take up to the slippage limit. That is the owner's chosen price for getting out fast. | `guards_fire_only_after_the_wait_and_never_below_the_floor` (60 random guards, 1,864 pokes, 101 refused swaps), `a_bad_pool_price_reverts_and_keeps_the_guard_armed` |
| **Oracle lags a fast crash** | Same floor: while the pool is far below the oracle price, the swap reverts. | The guard sells once the oracles catch up, at the lower price, or never if the pool stays below the floor. A gap is not a stop-loss order. | same |
| **The exit coin is sinking too** | A guard will not fire while the exit coin's own price is under the line (`ExitUnhealthy`). It stays armed. | The owner holds the watched coin until the exit coin recovers. | `guards_fire_only_after_the_wait_and_never_below_the_floor`, `will_not_flee_into_a_sinking_exit` |
| **A short dip** sets it off | The line must stay crossed for the whole wait (30 s, 2 min or 10 min on the site, up to 7 days in the contract). A poke above the line disarms it. | A dip longer than the wait still fires. | `guards_fire_only_after_the_wait_and_never_below_the_floor`, `recovery_disarms`, `depeg_arms_waits_then_fires` |
| **Nobody pokes** | `poke` is open to anyone and pays the tip. The keeper runs on GitHub Actions in 55-minute watches, one pass every 20 s; the site has *Run the keeper now*; `keeper.mjs` runs anywhere. | GitHub schedules are best effort. On mainnet a guard would rely on tips, or on its owner running a keeper. | live: the keeper armed and fired guards with no page open, on this contract too (README, [The keeper](../README.md#the-keeper)) |
| **A hostile keeper** | It can only call `poke`; the contract decides what happens. It gets the tip set in the guard and nothing else. | It chooses when to poke within the rules, so it could pair a poke with a sandwich (see pool manipulation). | `guards_fire_only_after_the_wait_and_never_below_the_floor` (checks the owner's and the keeper's payouts on every fire) |
| **The admin key** is lost or stolen | The admin can add, change or remove markets and hand over the admin role. Each guard copies its oracle set when it is created, so this changes only guards drawn later. The router is fixed in the constructor. There is no upgrade function. | A thief could point a market at feeds it controls, and guards drawn after that would trust them. A guard's oracle set can be read before drawing (`market`) and after (`guard`). | `admin_changes_do_not_touch_existing_guards` |
| **The allowance** is abused | It is capped and expires at a ledger the owner picks. It is given only to the Tripwire contract, whose code cannot change, and `cancel_guard` sets it back to zero (cancel reads no price, so it works whatever the oracles do). | While a guard is live, the contract may sell up to the cap. That is the point of the guard. | `create_sets_a_capped_allowance_in_the_same_call`, `cancel_revokes_the_allowance`, `cancel_signed_earlier_still_lands_ledgers_later`, `moves_only_what_the_owner_still_has`, `expired_guard_is_not_live`, and the random guard test (never more than the cap or the balance) |
| **The site is changed** to ask for a different signature | Freighter shows every call before signing, and the site never holds a Freighter key. Mainnet is only read (prices and *Check a wallet*); no page signs anything on mainnet. | The browser test wallet keeps its testnet secret in the site's local storage, so any script running on the site could read it. It is meant for trying the demo with nothing installed; Freighter is the safer choice. | |
| **Fake alerts** | Alerts are sent to a public ntfy topic named after the owner's address. Every alert links its transaction, and nothing reads alerts back. | Anyone who knows an address can read its topic (the same events are public on chain) or post a fake message to it. Check the transaction link. | |
| **Demo parts** taken as real | The demo feeds are open (anyone may set a price), the demo coins come from a public faucet, and the keeper uses a fresh Friendbot account for each run. When testnet's fees outgrow a wallet, a throwaway Friendbot account pays them; the visitor's signature is the same. | None of this would exist on mainnet. On testnet anyone can crash the demo price, which is the point of the demo. | |

## Known limits

1. **A colluding majority of a guard's oracles** can fire it or hold it back. The quorum and the
   outlier rule only protect against a minority.
2. **Somebody has to poke.** The contract never acts on its own.
3. **Gaps.** A guard sells after the wait, at whatever the pool pays above the floor. It cannot
   sell at the line once the price is already far below it.
4. **Slippage is the owner's price for speed.** A sandwich can take up to it.
5. **Testnet only, no audit.**

## Fixed since the first contracts

The contract has no upgrade function, so each fix below shipped as a new contract on the same
coins, feeds and pool. Guards drawn on an earlier contract stay there.

- **An absurd reading could stop the price** (found by the random tests on Dec 19). If any feed
  in a guard's set reported more than about 1.7 × 10^34 in 14 decimals (over $10^20 a unit),
  `dev * 10_000` in the outlier check overflowed, and `health` and `poke` failed on every call
  while that reading stood. No coins could move and owners could still cancel, but the guard
  could not fire. Now any reading above `MAX_PRICE` ($10^12 a unit) is an outlier before the
  arithmetic, which keeps every sum and product in the rule far below the i128 limit. The test
  `even_an_absurd_lie_cannot_stop_the_price` failed on the old code and passes on the new.
- **Cancelling failed on chain** (found on the live site on Dec 18). `cancel_guard` revoked the
  allowance with the current ledger number, which no longer matched what the owner had signed
  by the time the network ran it. Now it uses the guard's own expiry. Test
  `cancel_signed_earlier_still_lands_ledgers_later`.

## How it was checked

- **22 unit tests** in [`contracts/tripwire/src/test.rs`](../contracts/tripwire/src/test.rs),
  one or more per rule, with a mock router that has Soroswap's authorization flow.
- **5 random-input tests** in [`contracts/tripwire/tests/random.rs`](../contracts/tripwire/tests/random.rs),
  with no extra dependencies (a seeded generator; a failing case prints its seed):
  - 1,500 random oracle sets (1 to 5 sources; prices from below $0.01 to $10^6, zero and
    negative, and now and then a number no market could give, up to the largest an i128 holds;
    0 to 18 decimals; fresh, stale, ahead of time and millisecond timestamps; silent
    and failing feeds; random quorum, age and deviation limits), each compared with a separate,
    plain model of the price rule, then shuffled to check that order changes nothing;
  - 1,500 cases of an honest majority against liars that say anything, absurd numbers included:
    the price stays inside the honest range and a decision is always reached;
  - one feed sending the edge cases ($10^12 exactly, just above it, 10^34, i128::MAX) next to
    honest feeds, with and without the deviation check: the price stays at the honest one;
  - 800 cases checking that no stale, missing or failing reading is ever used;
  - 60 guards walked through up to 40 steps each (time passes, the three feeds move and
    sometimes one lies, the exit coin wobbles, the pool rate changes). After every poke the
    result, the guard's state, both balances and the keeper's tip are compared with what the
    rules say. Every swap that should be refused must change nothing.
- **The tests catch mistakes.** Three bugs were put into the contract one at a time: no
  allowance for clocks 60 s ahead, a quorum one short, a slippage floor twice as wide. Each made
  at least one random test fail. Then the contract was put back.
- **Bigger runs:** `TRIPWIRE_CASES=3000 cargo test -p tripwire --test random --release` passes
  (about 4 minutes).
- **On testnet:** [`scripts/e2e-testnet.sh`](../scripts/e2e-testnet.sh) against the real
  Soroswap router; recorded in [`docs/testnet-run.md`](testnet-run.md).
- **The deployed code is this code:** the README shows how to rebuild the wasm and compare it
  with the one on chain.
