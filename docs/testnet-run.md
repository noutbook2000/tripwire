# Recorded testnet run

`scripts/e2e-testnet.sh` against the contracts in `deployments/testnet.json` and the live
Soroswap testnet router, December 18, 2026 (UTC), on Tripwire
`CA66RF2LO3BQETVOPJKVYUDYAWMXYY7IX4JFNMVLG2HGF4FZY5UU5XLZ`. Explorer:
`https://stellar.expert/explorer/testnet/tx/<hash>`.

| Step | Result | Transaction |
| --- | --- | --- |
| Holder takes 1,000 DUSD from the faucet | balance 1,500 DUSD | `03b3b3a674b6e50782345b69ba4bc72e52f14b58a91fe0a47a9ae81390d59046` |
| `create_guard`: trigger $0.97, confirm 30 s, slippage 3%, tip 0.1%, cap 500 DUSD | guard #1, allowance 500 DUSD set in the same call | `ac3b4b3b9a53684e8eede0ba5187d98a871190173075f9bf7f7736efc05aef3f` |
| `poke` at $1.00 | `Healthy` | `689bdc2caff42a2a0f2ea8767b586813f15a54f6de7f48a6d89665c7b9d0d4df` |
| Feed C says $0.40, A and B say $1.00 | `Healthy` (C dropped as an outlier) | `b338ed48a4597c9daf448b69279d38db38c865d7f21ec242f38df31314c93c41` |
| Feeds A and B drop to $0.93 | `Armed` at $0.93 | `56cace4274bb00b187331f4fa9093204d0cb3c7bc31dc45bd543b4c412a83df1` |
| `poke` again at once | `Waiting` | `18c085ec34b391060b3074f899057ba42bb8392acbef814a635f58f1475db415` |
| `preview` after 30 s | amount 500, fair value 465.00, minimum 451.05, pool quote 454.55 SAFE | |
| `poke` | `Fired`: 500 DUSD swapped on Soroswap, 454.10 SAFE to the holder, 0.45 SAFE tip to the keeper | `8ee14d0a673c6b8aba28193c9732fb7e9ad9ec45b87a424a2a8ca21a582247c2` |
| `create_guard` again, cap 200 DUSD | guard #2, allowance 200 DUSD | `8dae3225a2198fb7eb547f6fd6ac217f8f0f183c4a0608934a16f6e9700ce11d` |
| `cancel_guard` | `Cancelled`, allowance 0 | `da47005e606b0c6ca872283343851434ddbb3022949779706d3ff7c8287cb288` |

After the run the holder had 1,000 DUSD (the uncapped rest) and Tripwire held nothing. The demo
pool is not repriced by the demo feeds: every demo fire sells DUSD into it, so by this run it
paid less than the oracle fair value (454.55 against 465.00), still above the 3% floor (451.05).
A pool quote under the floor would revert the swap and leave the guard armed. Since this run the
keeper tends the demo pool: when a DUSD buys more than 1% away from one SAFE it swaps faucet
coins back (`keeper/demo-pool.mjs`).

The first run, on the first contract (Dec 17): guard created `ea6ed83d7669469c5906901f2b3551db6864827e998ecdbbfd0b3f292f88f7e7`,
armed `41bb0eace73b4ae2b2ab57336c93bd3f4cb2d468a6eb2988de20317f48f5dac7`, fired
`99b11f6a31b43ebd634f627ce9fd08d941b4a76fd5e393e6ecd865f1c088d2ac` (500 DUSD → 495.53 SAFE).
