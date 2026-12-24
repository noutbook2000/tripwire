# The web app

`web/` is a small React app with five pages.

- **Home**: live prices of USDC, PYUSD, USDT0, USDe and EURC, read straight from the RedStone
  and Reflector contracts on Stellar **mainnet** by simulation (read-only, no wallet, no fees),
  with the contract's own rule: stale, missing and outlying feeds are dropped and the median of
  the rest decides. Hover a price to see its sources.
- **Testnet demo** (`#/try`): one screen, three steps (your line, crash, out). The heading says
  what to do now and the one button names what it will do. A price scale runs down the room;
  set your red line on it (drag it or click a price; the price shows next to the pointer).
  *Guard 1,000 DUSD at …* makes a throwaway test wallet, takes 1,000 DUSD from the faucet and
  guards it at that line. *Crash the price to …* drops two of the three open price sources
  (feeds) under your line; the page acts as a keeper while it is open (the [keeper](keeper.md)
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
    each event of your guards ([Alerts](keeper.md#alerts));
  - past guards with what they swapped (*Your guards*), and the contract's recent events
    (*Everyone*).
- **Check a wallet** (`#/check`): paste any Stellar address (a muxed `M…` one counts as its
  base account). One Horizon request lists its trustlines; each is matched to a watched
  stablecoin by contract address, derived from the asset's code and issuer, so a look-alike asset
  with the same code never counts. With the home page's live prices, the page shows what the
  wallet holds and what a fall to 0.950, 0.900 or 0.870 would cost it, left alone and guarded at
  your line. It assumes the guard swaps near the line (a sudden gap swaps lower) and counts as
  guarded only what one swap could sell now within 1%, worked out from the reserves of the deepest
  Aquarius and Soroswap pools ([`web/src/lib/depth.ts`](../web/src/lib/depth.ts)); the page also says
  how much of that Soroswap alone would take.
  Mainnet and read-only: nothing to sign or connect. *Try a large exchange wallet* checks an
  address labelled as an exchange in Stellar Expert's directory, for anyone without a mainnet
  wallet.

- **March 2023** (`#/march-2023`): the days USDC broke, minute by minute, on the real trades of Kraken,
  Bitstamp and Bitfinex. The fall plays in ten seconds; then drag the line or change the wait and the
  page says when the guard would have fired, what $1,000 would have left as, and what it would have
  cost you once USDC came back. The rule is a copy of the contract's
  ([`web/src/lib/march.ts`](../web/src/lib/march.ts)); the contract runs over the same prices in
  [`tests/march.rs`](../contracts/tripwire/tests/march.rs), and `npm test` holds the copy to its answers.
  The swap is counted at the guard's worst price, 1% under the oracles, into a coin that stayed at $1.

The hosted copy is built by Vercel from the repository root (`vercel.json`) on every push to
`main`. To run it locally, see [How to run](../README.md#how-to-run).
