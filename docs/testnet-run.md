# Recorded testnet run

`scripts/e2e-testnet.sh` against the contracts in `deployments/testnet.json` and the live
Soroswap testnet router, December 19, 2026 (UTC), on Tripwire
`CBDHARQPLX4BSDVF65UDBPTH4W2QDHQ2IV6LHJ5UDIRRYVP3BCB2AFCL`. Explorer:
`https://stellar.expert/explorer/testnet/tx/<hash>`.

| Step | Result | Transaction |
| --- | --- | --- |
| Holder takes 1,000 DUSD from the faucet | balance 4,099.09 DUSD | `9fd4922429b39f47ef1b39318ef1f1f5a53e5c563a36e17bb105d6166d0add31` |
| `create_guard`: trigger $0.97, confirm 30 s, slippage 3%, tip 0.1%, cap 500 DUSD | guard #1, allowance 500 DUSD set in the same call | `04179670808230f83def7ce60efc47a65087fd02e04eb129777b565cc2cf83a2` |
| `poke` at $1.00 | `Healthy` | `23f6c1895fa8115e47e361010a53eccf29c316116cbd13e6c46799a7ef4cee42` |
| Feed C says $0.40, A and B say $1.00 | `Healthy` (C dropped as an outlier) | `f4a01540e2a9edd70a409124646e1682be53a755953f37c01e5e7e5f0f3a30fe` |
| Feeds A and B drop to $0.93 | `Armed` at $0.93 | `fd426796432263d9d1fe31f93b7d08e164eab75de24bc80db3930855fb68ceb9` |
| `poke` again at once | `Waiting` | `5a0276cabc0f8b6a4787e9147c6d27afacd88118b33b27f1851a93d1747c3089` |
| `preview` after the wait | amount 500, fair value 465.00, minimum 451.05, pool quote 487.35 SAFE | |
| `poke` | `Fired`: 500 DUSD swapped on Soroswap, 486.87 SAFE to the holder, 0.49 SAFE tip to the keeper | `bb8f8c42dcbe2a6bd43008d604173bc8d0293fd1931741888e3af09b23d6a4cf` |
| `create_guard` again, cap 200 DUSD | guard #2, allowance 200 DUSD | `d0139492edbbe50f212d2c947b10aec5dbce362f5fa5ebc679b2b43e45db0c04` |
| `cancel_guard` | `Cancelled`, allowance 0 | `684c0f0bb0d496ad880facb83a9cbc5550385d43c94bfb4b600e6d9ca002a52f` |

The public testnet RPC dropped a connection right after the 30-second wait, so the script
stopped there; the rest was run from that step on the same guard (it was armed at 13:23 UTC and
fired at 13:58). After the run the holder had 3,599.09 DUSD (the uncapped rest) and Tripwire held
nothing.

The keeper keeps the demo pool near one SAFE for one DUSD (`keeper/demo-pool.mjs`), and the pool
does not follow the demo feeds. So with the feeds at $0.93 the pool paid more than the oracle
fair value (487.35 against 465.00). A pool quote under the floor (451.05) would revert the swap
and leave the guard armed.

The run on the second contract, `CA66RF2LO3BQETVOPJKVYUDYAWMXYY7IX4JFNMVLG2HGF4FZY5UU5XLZ`
(Dec 18): guard created `ac3b4b3b9a53684e8eede0ba5187d98a871190173075f9bf7f7736efc05aef3f`, armed
`56cace4274bb00b187331f4fa9093204d0cb3c7bc31dc45bd543b4c412a83df1`, fired
`8ee14d0a673c6b8aba28193c9732fb7e9ad9ec45b87a424a2a8ca21a582247c2` (500 DUSD → 454.10 SAFE),
cancelled `da47005e606b0c6ca872283343851434ddbb3022949779706d3ff7c8287cb288`.

The first run, on the first contract (Dec 17): guard created `ea6ed83d7669469c5906901f2b3551db6864827e998ecdbbfd0b3f292f88f7e7`,
armed `41bb0eace73b4ae2b2ab57336c93bd3f4cb2d468a6eb2988de20317f48f5dac7`, fired
`99b11f6a31b43ebd634f627ce9fd08d941b4a76fd5e393e6ecd865f1c088d2ac` (500 DUSD → 495.53 SAFE).
