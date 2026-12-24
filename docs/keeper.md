# The keeper

A guard only moves when someone calls `poke`. Anyone may, and the contract pays them the tip set
in the guard. [`keeper/keeper.mjs`](../keeper/keeper.mjs) is that someone:

- it lists every live guard, checks the price once per oracle set, simulates `poke` for the guards
  below their line and sends a transaction only when it changes something (armed, fired, sold a
  part, disarmed);
- it holds no key: the first time it has something to send it makes a fresh testnet account and
  has Friendbot fund it (or it signs with `KEEPER_SECRET` if you set one);
- [GitHub Actions](../.github/workflows/keeper.yml) runs it so guards fire with the site closed.
  GitHub treats the five-minute schedule as best effort and starts a run every 40 to 60 minutes,
  so each run watches for 55 minutes, one pass every 20 seconds, and the next one queues behind
  it;
- it also tends the demo pool every 10 minutes ([`keeper/demo-pool.mjs`](../keeper/demo-pool.mjs)). The demo's prices
  are set by hand, but its Soroswap pool is real, and every demo guard that fires sells DUSD into
  it. Left alone, a DUSD would buy less and less SAFE until the pool paid less than the guard's
  floor and Tripwire sold smaller parts, then nothing (as it should). So when a DUSD buys more than 1% away from
  one SAFE, the keeper takes coins from the demo faucet and swaps them the other way. A real
  market needs none of this. First run, Dec 18: the pool had drifted to 0.945 SAFE per DUSD and
  three runs put it back to 1.000 ([ee90fe02…](https://stellar.expert/explorer/testnet/tx/ee90fe028942de5544444ec3b7f0cb653b097d39dc6f466040e34c6babb3d8e9),
  [aa6b932e…](https://stellar.expert/explorer/testnet/tx/aa6b932e9f065c4bd1c47b946027c80915ab5d71010c67031887b53c9b6cfe96),
  [43372360…](https://stellar.expert/explorer/testnet/tx/43372360bb81c91d25d33bb4e9e2e79c000b0396585293e5b5ddef6d071d54d7));
- and it keeps the demo's prices from going stale ([`keeper/demo-feeds.mjs`](../keeper/demo-feeds.mjs)). A
  guard trusts a reading for three days, so after three quiet days the demo coins would have no
  price and no guard could arm. When nobody has set a demo coin for two days, the keeper puts its
  three feeds back to 1.000; when only some of them are that old, it posts their own last price
  again, so whatever a visitor left (one source lying, a crash) stays as it was;
- and it tells owners what happened ([Alerts](#alerts)).

## Alerts

After each pass the keeper reads Tripwire's new events and posts each one as a push through
[ntfy](https://ntfy.sh), a free push service with apps for Android and iOS and a web app, no
sign-up ([`keeper/alerts.mjs`](../keeper/alerts.mjs)). Each owner has a topic, `tw-<address>`;
*Your guards* links to it. The messages read like this:

| Event | Push |
| --- | --- |
| `guard_created` | **Guard #21 drawn.** Watching DUSD with your line at 0.970, up to 1,000 DUSD. You will get a message here if it falls under. |
| `guard_armed` | **Guard #20 armed: DUSD at 0.950.** DUSD is under your line at 0.970. If it stays under for 2 min, Tripwire swaps it into SAFE. |
| `guard_disarmed` | **Guard #20 stood down.** DUSD is back at 0.990, above your line at 0.970. Still watching. |
| `guard_fired` | **Guard #20 fired.** 1,000 DUSD swapped for 986.18 SAFE on Soroswap at 0.950, sent to your wallet. |
| `guard_fired`, some left | **Guard #20 sold a part.** 500 DUSD swapped for 471.03 SAFE on Aquarius at 0.950, sent to your wallet. No pool takes the other 500 DUSD at a fair price in the same swap: they go next, or as the pools refill, or stay yours if DUSD comes back over your line. |
| `guard_cancelled` | **Guard #21 cancelled.** Tripwire can no longer move your DUSD: the allowance is back to zero. |

Armed and fired go out at high priority. Tapping a push opens its transaction on Stellar Expert.
The keeper keeps no state between runs: each run starts 15 minutes back and skips any event
whose push is already on the topic (ntfy keeps messages for 12 hours).

ntfy.sh topics are public. Anyone who knows your address can read your alerts (the same events
are public on chain anyway), and anyone can post to your topic. So treat a push as a reason to
look, not as proof: open its transaction before you act on it. The guard itself never depends on
alerts; it fires whether you read them or not.

## Recorded runs

On the third contract (`CBDHARQP…AFCL`), with no page open (Dec 19, 2026): guard #4 (1,000 DUSD at 0.970, a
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

## Run it yourself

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
