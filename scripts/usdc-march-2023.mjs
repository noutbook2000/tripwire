// Makes web/src/data/usdc-march-2023.txt again: what USDC cost in dollars on Kraken, Bitstamp and
// Bitfinex, minute by minute, from noon on March 10 to the end of March 13, 2023 (UTC). It asks only
// the exchanges' public trade history, with no key, at about one request a second:
//   node scripts/usdc-march-2023.mjs > web/src/data/usdc-march-2023.txt      (about 10 minutes)
const FROM = Date.UTC(2023, 2, 10, 12) / 1000;
const TO = Date.UTC(2023, 2, 14) / 1000;
const pause = (ms) => new Promise((r) => setTimeout(r, ms));

async function ask(url) {
  for (let i = 0; ; i++) {
    try {
      const r = await fetch(url, { signal: AbortSignal.timeout(25_000) });
      if (!r.ok) throw new Error(`${r.status} from ${new URL(url).host}`);
      const v = await r.json();
      if (v.error?.length) throw new Error(String(v.error));
      return v;
    } catch (e) {
      if (i === 6) throw e;
      await pause(2_000 + 3_000 * i);
    }
  }
}

/** Each returns Map(minute, last price traded in it); a minute with no trade is not in the map. */
const FEEDS = {
  async Kraken() {
    const last = new Map();
    for (let since = BigInt(FROM) * 10n ** 9n; since < BigInt(TO) * 10n ** 9n; await pause(1_100)) {
      const { result } = await ask(`https://api.kraken.com/0/public/Trades?pair=USDCUSD&since=${since}&count=1000`);
      const trades = Object.entries(result).find(([k]) => k !== 'last')[1];
      for (const [price, , t] of trades) if (t < TO) last.set(Math.floor(t / 60) * 60, price);
      if (trades.length < 1000) break;
      since = BigInt(result.last);
    }
    return last;
  },
  async Bitstamp() {
    const last = new Map();
    for (let t = FROM; t < TO; t += 60_000, await pause(300)) {
      const { data } = await ask(`https://www.bitstamp.net/api/v2/ohlc/usdcusd/?step=60&limit=1000&start=${t}`);
      for (const c of data.ohlc) if (Number(c.volume) > 0 && Number(c.timestamp) < TO) last.set(Number(c.timestamp), c.close);
    }
    return last;
  },
  async Bitfinex() {
    const last = new Map();
    for (let t = FROM; t < TO; t += 300_000, await pause(3_000)) {
      const end = Math.min(TO, t + 300_000) * 1000 - 1;
      const rows = await ask(`https://api-pub.bitfinex.com/v2/candles/trade:1m:tUDCUSD/hist?start=${t * 1000}&end=${end}&limit=5000&sort=1`);
      for (const [ms, , close] of rows) last.set(ms / 1000, close);
    }
    return last;
  },
};

const feeds = await Promise.all(Object.values(FEEDS).map((get) => get()));
const out = [
  '# USDC in US dollars, March 10-13, 2023 (UTC): the last trade of each minute on three exchanges,',
  '# in 1/100000 of a dollar. "." is a minute with no trade. Made by scripts/usdc-march-2023.mjs.',
  `from ${FROM} step 60 feeds ${Object.keys(FEEDS).join(' ')}`,
];
for (let t = FROM; t < TO; t += 60) out.push(feeds.map((f) => (f.has(t) ? Math.round(Number(f.get(t)) * 1e5) : '.')).join(' '));
console.log(out.join('\n'));
