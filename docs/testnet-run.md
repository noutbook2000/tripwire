# Recorded testnet run

`scripts/e2e-testnet.sh` and `scripts/e2e-parts-testnet.sh` against the contracts in
`deployments/testnet.json` and the live Soroswap testnet router, December 24, 2026 (UTC), on Tripwire
`CAJGXN4FBSPDQ4SMKAHEHMCAZZOOM3JF3HLJCCUBJ4OVRZSR6XOPG4EK`. Explorer:
`https://stellar.expert/explorer/testnet/tx/<hash>`.

## A guard that leaves in one swap

| Step | Result | Transaction |
| --- | --- | --- |
| Holder takes 1,000 DUSD from the faucet | balance 4,599.09 DUSD | `537abdd61c484974a760e33858b333002a2cc3e4f085df78312441f0c37bb591` |
| `create_guard`: trigger $0.97, confirm 30 s, slippage 3%, tip 0.1%, cap 500 DUSD | guard #1, allowance 500 DUSD set in the same call | `78267fe1af28d6d92e631f0d7f23eac8297c8b26da7090a93ed1662ac3e3a592` |
| `poke` at $1.00 | `Healthy` | `bc1acdf0f2a061730f24a7452b3c6a954f613c257565827959d68c309b85851b` |
| Feed C says $0.40, A and B say $1.00 | `Healthy` (C dropped as an outlier) | `fab6b6fd0bd61022dd436642c04187b90c8394eed4510a1c50918e9850e361d0` |
| Feeds A and B drop to $0.93 | `Armed` at $0.93 | `8babbadfa5aa77563d08189361c9e322bbe3ff75cc19f277508559b5961abe3b` |
| `poke` again at once | `Waiting` | `51b78e1b250a137ee28c39fca7e670df1b3fb76d7de28ef663c692ce8b84381f` |
| `preview` after the wait | amount 500, fair value 465.00, minimum 451.05, pool quote 496.03 SAFE, so all 500 fit | |
| `poke` | `Fired`: 500 DUSD swapped on Soroswap, 495.53 SAFE to the holder, 0.50 SAFE tip to the keeper | `a97b970ec906a2bebc41441bbc03a1763a7779897b448243151d7102b5160a16` |
| `create_guard` again, cap 200 DUSD | guard #2, allowance 200 DUSD | `66285d4ae0661baa4255490bb5f5ebe0bd8b8251d1db157bb2e46da21d2914d7` |
| `cancel_guard` | `Cancelled`, allowance 0 | `629b463cfd1f4cac87ac639d6021b13d4e2e384c7c60078cad75b6183dd6a118` |

The keeper keeps the demo pool near one SAFE for one DUSD (`keeper/demo-pool.mjs`), and the pool
does not follow the demo feeds. So with the feeds at $0.93 the pool paid more than the oracle
fair value (496.03 against 465.00).

## A guard too big for the pool

The same holder guards 3,000 DUSD and accepts only 0.1% slippage. The pool holds about 100,000 of
each coin, so it can't take 3,000 at that price in one go.

| Step | Result | Transaction |
| --- | --- | --- |
| `create_guard`: trigger $0.985, no wait, slippage 0.1%, tip 0.1%, cap 3,000 DUSD | guard #3 | `a90e90f71ace8d8b3c30eba1b316ea20053fe182efd9214b3989d71420a2c521` |
| All three feeds drop to $0.98, `poke` | `FiredPart`: 750 DUSD for 734.15 SAFE; the other 2,250 stay in the wallet, still guarded | `af74ec88a4fccda86f6084f163243f650f4d33e3f5eb1bcbd8d7918f8dd14a33` |
| The keeper puts 1,000 faucet SAFE into the pool | the pool can take more | `06269eaec358ee27ce80ca40d7050003ec75a835e0aeb11ea6af718557db205f` |
| The keeper pokes | `FiredPart`: 1,125 more for 1,102.93 SAFE | `0c936939108e750f4740fdea71f0b5f133a542c91935e1ef36406c068fc1fe43` |
| The keeper puts in another 1,000 SAFE | the pool can take the rest | `d692b7991e29405e7d069f5ca13b11da3df9cfd1f6f60908d263f72fdc727f5b` |
| The keeper pokes | `Fired`: the last 1,125 for 1,100.58 SAFE | `6ea6c869a93e68b86ccc88b6bee17c9d3513bc39adb01ffd685641daa9fd3160` |

In all, 3,000 DUSD became 2,937.66 SAFE in 3 parts, 40 seconds from the first to the last, plus a
2.94 SAFE tip. That is 0.9802 SAFE per DUSD before the tip, against an oracle price of $0.98. The
refills stand in for the traders who would do this on a real market.

## Earlier contracts

The run on the third contract, `CBDHARQPLX4BSDVF65UDBPTH4W2QDHQ2IV6LHJ5UDIRRYVP3BCB2AFCL` (Dec 19):
guard created `04179670808230f83def7ce60efc47a65087fd02e04eb129777b565cc2cf83a2`, armed
`fd426796432263d9d1fe31f93b7d08e164eab75de24bc80db3930855fb68ceb9`, fired
`bb8f8c42dcbe2a6bd43008d604173bc8d0293fd1931741888e3af09b23d6a4cf` (500 DUSD → 486.87 SAFE),
cancelled `684c0f0bb0d496ad880facb83a9cbc5550385d43c94bfb4b600e6d9ca002a52f`.

The run on the second contract, `CA66RF2LO3BQETVOPJKVYUDYAWMXYY7IX4JFNMVLG2HGF4FZY5UU5XLZ`
(Dec 18): guard created `ac3b4b3b9a53684e8eede0ba5187d98a871190173075f9bf7f7736efc05aef3f`, armed
`56cace4274bb00b187331f4fa9093204d0cb3c7bc31dc45bd543b4c412a83df1`, fired
`8ee14d0a673c6b8aba28193c9732fb7e9ad9ec45b87a424a2a8ca21a582247c2` (500 DUSD → 454.10 SAFE),
cancelled `da47005e606b0c6ca872283343851434ddbb3022949779706d3ff7c8287cb288`.

The first run, on the first contract (Dec 17): guard created `ea6ed83d7669469c5906901f2b3551db6864827e998ecdbbfd0b3f292f88f7e7`,
armed `41bb0eace73b4ae2b2ab57336c93bd3f4cb2d468a6eb2988de20317f48f5dac7`, fired
`99b11f6a31b43ebd634f627ce9fd08d941b4a76fd5e393e6ecd865f1c088d2ac` (500 DUSD → 495.53 SAFE).
