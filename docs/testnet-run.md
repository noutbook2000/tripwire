# Recorded testnet run

`scripts/e2e-testnet.sh` against the contracts in `deployments/testnet.json` and the live
Soroswap testnet router, December 17, 2026 (UTC). Explorer:
`https://stellar.expert/explorer/testnet/tx/<hash>`.

| Step | Result | Transaction |
| --- | --- | --- |
| Holder takes 1,000 DUSD from the faucet | balance 1,000 DUSD | |
| `create_guard`: trigger $0.97, confirm 30 s, slippage 3%, tip 0.1%, cap 500 DUSD | guard #1, allowance 500 DUSD set in the same call | `ea6ed83d7669469c5906901f2b3551db6864827e998ecdbbfd0b3f292f88f7e7` |
| `poke` at $1.00 | `Healthy` | |
| Feed C says $0.40, A and B say $1.00 | `Healthy` (C dropped as an outlier) | |
| Feeds A and B drop to $0.93 | `Armed` at $0.93 | `41bb0eace73b4ae2b2ab57336c93bd3f4cb2d468a6eb2988de20317f48f5dac7` |
| `poke` again at once | `Waiting` | |
| `preview` after 30 s | amount 500, fair value 465.00, minimum 451.05, pool quote 496.03 SAFE | |
| `poke` | `Fired`: 500 DUSD swapped on Soroswap, 495.53 SAFE to the holder, 0.50 SAFE tip to the keeper | `99b11f6a31b43ebd634f627ce9fd08d941b4a76fd5e393e6ecd865f1c088d2ac` |

After the run the holder had 500 DUSD (the uncapped rest) and 495.53 SAFE. Tripwire held
nothing. The demo pool was not repriced by the demo feeds, which is why the pool paid more
than the oracle fair value; the slippage bound only sets the floor.
