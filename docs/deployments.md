# Deployments

Tripwire has no upgrade function, so each fix ships as a new contract on the same coins,
feeds and pool. Guards drawn on an earlier contract stay there; the site and the keeper follow
the current one.

- `CBIRTALRY3TCC6MZISAP34GZWWW4PASF3O6LAXMBRJLIMHSYN5FOG5Z7` (Dec 17–18): its `cancel_guard`
  revoked the allowance with the current ledger number, which no longer matched what the owner
  had signed by the time the network ran it, so cancelling failed on chain.
- `CA66RF2LO3BQETVOPJKVYUDYAWMXYY7IX4JFNMVLG2HGF4FZY5UU5XLZ` (Dec 18–19): one feed reporting an absurd price (above $10^20) overflowed the outlier
  check and stopped guards on that market from firing while it stood. Found by the random tests;
  see [docs/threat-model.md](threat-model.md#fixed-since-the-first-contracts).
- `CBDHARQPLX4BSDVF65UDBPTH4W2QDHQ2IV6LHJ5UDIRRYVP3BCB2AFCL` (Dec 19–24): it sold the whole
  guard in one swap or nothing, so a guard bigger than the pool could take would not have got out.
- `CAJGXN4FBSPDQ4SMKAHEHMCAZZOOM3JF3HLJCCUBJ4OVRZSR6XOPG4EK` (Dec 24): it sold only on Soroswap,
  while nearly all the stablecoin money on Stellar mainnet is in Aquarius pools.

## Your own deployment

```bash
stellar keys generate tw-admin  --network testnet --fund
stellar keys generate tw-holder --network testnet --fund
stellar keys generate tw-keeper --network testnet --fund
scripts/deploy-testnet.sh               # builds and deploys your own copy; writes deployments/testnet.json
scripts/aquarius-pool.sh                # opens a DUSD/SAFE pool on Aquarius; new guards may sell there too
scripts/e2e-testnet.sh                  # guard → rogue feed ignored → depeg → armed → fired → cancel
scripts/e2e-parts-testnet.sh            # a guard too big for the pool: sells a part, the keeper sells the rest
scripts/e2e-aquarius-testnet.sh         # a guard that sells on Aquarius, because it pays more there
```

`scripts/deploy-tripwire.sh` deploys only a new Tripwire contract onto the demo coins, feeds and
pool already in `deployments/testnet.json`. Tripwire has no upgrade function, on purpose (nobody
can change the rules under a live guard), so a fix to it ships as a new contract.

`deploy-testnet.sh` overwrites `deployments/testnet.json`, so the web app and the keeper then use
your copy (restart `npm run dev`). `git checkout deployments/testnet.json` goes back to the shared
one.
