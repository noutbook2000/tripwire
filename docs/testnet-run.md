# Recorded testnet run

`scripts/e2e-testnet.sh`, `scripts/e2e-aquarius-testnet.sh` and `scripts/e2e-parts-testnet.sh` against
the contracts in `deployments/testnet.json` and the testnet contracts of Soroswap and Aquarius,
December 24, 2026 (UTC), on Tripwire
`CBW6FEEGXMSTKGYKDOEDGAOHSL62JHDLUPVJCP7OITR2ZHZ52NM6ATOM`. Explorer:
`https://stellar.expert/explorer/testnet/tx/<hash>`.

## A guard that leaves in one swap

| Step | Result | Transaction |
| --- | --- | --- |
| Holder takes 1,000 DUSD from the faucet | balance 2,099.09 DUSD | `601407ea9fc5c16bd46b06ab8802e98aeb1fbb487dccbcedae203b06923efce4` |
| `create_guard`: trigger $0.97, confirm 30 s, slippage 3%, tip 0.1%, cap 500 DUSD, Soroswap only | guard #1, allowance 500 DUSD set in the same call | `3f3f900927b3e0c90e4dd241ad4b19e7c5b3c69554bdf2edc285f0231bbac0f9` |
| `poke` at $1.00 | `Healthy` | `c3e3299cd73a05f7f91d821f2f6769db074afccbcc06fcc10a52cae20cf0cc6f` |
| Feed C says $0.40, A and B say $1.00 | `Healthy` (C dropped as an outlier) | `17e404d4b7cbab566970839d06655ba3630e22ed6dc3b6ca730efcb23c11530a` |
| Feeds A and B drop to $0.93 | `Armed` at $0.93 | `32877b43374b9bf5e3bfd5468f9390fdfe7f0403877dec73d4cceea78ade264c` |
| `poke` again at once | `Waiting` | `96133e08f2c4a925ac27e9de4f6a68abafb9faf8baf4fbcee841b042899b75da` |
| `preview` after the wait | amount 500, fair value 465.00, minimum 451.05, pool quote 491.63 SAFE, so all 500 fit | |
| `poke` | `Fired`: 500 DUSD swapped on Soroswap, 491.13 SAFE to the holder, 0.49 SAFE tip to the keeper | `d242baad89af94661d231d1a8bacbad467554ffd5449a51bd3b0213187f2b4ac` |
| `create_guard` again, cap 200 DUSD | guard #2, allowance 200 DUSD | `8298719b5b15f4e9856e6fb89a92331e4a19adb06078ba407096a3102ca4ca16` |
| `cancel_guard` | `Cancelled`, allowance 0 | `945a4089cd7cba3f2834a4060aaf56b364b95abe680befc13b52f2bdddb5081f` |

The demo pools do not follow the demo feeds. So with the feeds at $0.93 the pool paid more than the
oracle fair value (491.63 against 465.00).

## A guard that may sell on both exchanges

`scripts/aquarius-pool.sh` opened a DUSD/SAFE stable pool on Aquarius,
`CANQ6QFHP72VD3NNQLFXV3BPZYMMS25AZKGE3B3IGY4Y6YAS7S4OGJEO`
(`1f9d6611ee79a53885157f7247c2932a6abfc52758e3aae6e0f6a20b87321342`), and put 100,000 of each coin in it
(`296d64cd4dca89845580494659ad1d8fdfaecf8490303e41dd5ad5adda734ccd`).

| Step | Result | Transaction |
| --- | --- | --- |
| `create_guard`: trigger $0.97, no wait, slippage 3%, tip 0.1%, cap 500 DUSD, the Aquarius pool named | guard #3 | `88cc99052407b663328490a0232c667ab04caf9c47a6a8179529f45ad5c013d9` |
| Both exchanges quoted for 500 DUSD | Soroswap 486.79 SAFE, Aquarius 499.50 SAFE | |
| All three feeds drop to $0.95, `poke` | `Fired`: sold on Aquarius, 499.00 SAFE to the holder, 0.50 SAFE tip | `63406483decc9f2a666fb229729cc2a31c079b52cc9214a43de0c9be926d7b53` |

## A guard too big for the pool

The same holder guards 3,000 DUSD, on Soroswap only, and accepts only 0.1% slippage. The pool holds
about 100,000 of each coin, so it can't take 3,000 at that price in one go.

| Step | Result | Transaction |
| --- | --- | --- |
| `create_guard`: trigger $0.985, no wait, slippage 0.1%, tip 0.1%, cap 3,000 DUSD | guard #5 | `62f660cb54d5c23638c33a59d748503c3668a95db301ce09393b7bdad57519a3` |
| All three feeds drop to $0.98, `poke` | `FiredPart`: 1,500 DUSD for 1,469.47 SAFE; the other 1,500 stay in the wallet, still guarded | `698760d1985a58108b8fb8e52eb7c0b6647569206f198b2c0cb52754aea506ff` |
| The keeper puts 1,000 faucet SAFE into the pool | the pool can take more | `fcab8391c87deb5d15e7a308ed283b347247a480532305aeb4b76098fd0ab90b` |
| The keeper pokes | `FiredPart`: 375 more for 367.95 SAFE | `2906000c2d8d12b17706764f5312c24df4a6bf95b42b6f9e7895fdc4881556af` |
| The keeper puts in another 932 SAFE | the pool can take the rest | `a49a4ecaf066b1ab3e6f39d9adec0f5e445c60276abd7d06e7c816cade3373ca` |
| The keeper pokes | `Fired`: the last 1,125 for 1,108.09 SAFE | `7e94bbe9cee8cbf3785b3e99bb75c5107ac7715af1b5292510ed4133e474261a` |

In all, 3,000 DUSD became 2,945.51 SAFE in 3 parts, 40 seconds from the first to the last, plus a
2.95 SAFE tip. That is 0.9828 SAFE per DUSD before the tip, against an oracle price of $0.98. The refills stand in for the traders who would do this on a real market.

## Earlier contracts

The runs on the fourth contract, `CAJGXN4FBSPDQ4SMKAHEHMCAZZOOM3JF3HLJCCUBJ4OVRZSR6XOPG4EK` (Dec 24): guard
created `78267fe1af28d6d92e631f0d7f23eac8297c8b26da7090a93ed1662ac3e3a592`, armed
`8babbadfa5aa77563d08189361c9e322bbe3ff75cc19f277508559b5961abe3b`, fired
`a97b970ec906a2bebc41441bbc03a1763a7779897b448243151d7102b5160a16` (500 DUSD → 495.53 SAFE),
cancelled `629b463cfd1f4cac87ac639d6021b13d4e2e384c7c60078cad75b6183dd6a118`. A guard on 3,000 DUSD
sold 750 (`af74ec88a4fccda86f6084f163243f650f4d33e3f5eb1bcbd8d7918f8dd14a33`), 1,125
(`0c936939108e750f4740fdea71f0b5f133a542c91935e1ef36406c068fc1fe43`) and 1,125
(`6ea6c869a93e68b86ccc88b6bee17c9d3513bc39adb01ffd685641daa9fd3160`) for 2,937.66 SAFE.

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
