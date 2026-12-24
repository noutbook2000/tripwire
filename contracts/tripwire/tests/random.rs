//! Random-input tests. The unit tests in `src/test.rs` check chosen cases; these generate thousands
//! of oracle readings and price paths and check every one of them against:
//!
//! - a plain model of the price rule, written apart from the contract (`model`);
//! - the promises in the README: a lying minority of oracles can neither move the price outside
//!   the honest range nor stop a decision, and the order of the sources doesn't matter;
//! - a model of the guard: it fires only after the price has stayed under the line for the whole
//!   wait, sells the largest part (all, a half, a quarter …) the pool takes at no worse than the
//!   oracle price minus the slippage limit, moves no more than the cap over all its swaps, and
//!   changes nothing when the pool takes none.
//!
//! The runs are reproducible: every case comes from a seed, printed when a case fails.
//! More cases: `TRIPWIRE_CASES=20000 cargo test -p tripwire --test random --release`.

#[path = "common/aquarius.rs"]
mod aquarius;
#[path = "common/router.rs"]
mod router;

use demo_oracle::{Asset as OAsset, DemoOracle, DemoOracleClient};
use aquarius::{MockAquarius, MockAquariusClient, MockPool, MockPoolClient};
use router::{MockRouter, MockRouterClient};
use soroban_sdk::{
    contract, contractimpl, symbol_short,
    testutils::{Address as _, EnvTestConfig, Ledger, MockAuth, MockAuthInvoke},
    token::{StellarAssetClient, TokenClient},
    vec, Address, Env, IntoVal, Vec,
};
use tripwire::{
    Asset, GuardState, Health, NewGuard, Outcome, PokeResult, PriceData, ReadingStatus, SourceInput, Tripwire, TripwireClient,
    ONE,
};

const T0: u64 = 1_800_000_000;
const UNIT: i128 = 10_000_000;

fn cases(default: u64) -> u64 {
    std::env::var("TRIPWIRE_CASES").ok().and_then(|v| v.parse().ok()).unwrap_or(default)
}

fn env() -> Env {
    let env = Env::new_with_config(EnvTestConfig { capture_snapshot_at_drop: false });
    env.cost_estimate().budget().reset_unlimited();
    env.ledger().set_timestamp(T0);
    env.ledger().set_sequence_number(1_000);
    env
}

// ───────────────────────────── a seeded generator ─────────────────────────────

struct Rng(u64);

impl Rng {
    fn new(seed: u64) -> Rng {
        Rng(seed.wrapping_mul(0x9E37_79B9_7F4A_7C15) | 1)
    }
    fn next(&mut self) -> u64 {
        // xorshift64*
        self.0 ^= self.0 >> 12;
        self.0 ^= self.0 << 25;
        self.0 ^= self.0 >> 27;
        self.0.wrapping_mul(0x2545_F491_4F6C_DD1D)
    }
    fn below(&mut self, n: u64) -> u64 {
        self.next() % n
    }
    fn chance(&mut self, pct: u64) -> bool {
        self.below(100) < pct
    }
    fn pick<T: Copy>(&mut self, xs: &[T]) -> T {
        xs[self.below(xs.len() as u64) as usize]
    }
    /// Uniform in lo..=hi.
    fn range(&mut self, lo: i128, hi: i128) -> i128 {
        lo + (self.next() as i128).rem_euclid(hi - lo + 1)
    }
}

/// Dollars (as a fraction of ONE) to 14-decimal fixed point.
fn usd(x: f64) -> i128 {
    (x * ONE as f64) as i128
}

// ───────────────────────────── an oracle that says anything ─────────────────────────────

/// A SEP-40 feed whose next answer the test sets directly: any price, any timestamp, any
/// decimals, nothing at all, or a failing call.
#[contract]
pub struct AnyOracle;

#[contractimpl]
impl AnyOracle {
    pub fn put(env: Env, decimals: u32, reading: Option<PriceData>, broken: bool) {
        let s = env.storage().instance();
        s.set(&symbol_short!("d"), &decimals);
        s.set(&symbol_short!("b"), &broken);
        match reading {
            Some(r) => s.set(&symbol_short!("p"), &r),
            None => s.remove(&symbol_short!("p")),
        }
    }
    pub fn decimals(env: Env) -> u32 {
        env.storage().instance().get(&symbol_short!("d")).unwrap_or(14)
    }
    pub fn lastprice(env: Env, _asset: Asset) -> Option<PriceData> {
        if env.storage().instance().get(&symbol_short!("b")).unwrap_or(false) {
            panic!("feed down");
        }
        env.storage().instance().get(&symbol_short!("p"))
    }
}

#[derive(Clone, Copy, Debug)]
enum Kind {
    /// Answers with `price` and `ts`.
    Says,
    /// Answers with no price.
    Silent,
    /// The call fails.
    Broken,
}

#[derive(Clone, Copy, Debug)]
struct Src {
    kind: Kind,
    decimals: u32,
    /// The raw price in the feed's own decimals.
    price: i128,
    /// Seconds, or milliseconds for some feeds.
    ts: u64,
}

/// 14-decimal price to the feed's own decimals (truncating, as a feed would).
fn raw(p14: i128, decimals: u32) -> i128 {
    if decimals <= 14 {
        p14 / 10i128.pow(14 - decimals)
    } else {
        p14 * 10i128.pow(decimals - 14)
    }
}

#[derive(Clone, Copy, Debug)]
struct Rule {
    quorum: u32,
    max_age: u64,
    max_dev_bps: u32,
}

// ───────────────────────────── the model ─────────────────────────────

#[derive(Debug, PartialEq)]
struct Verdict {
    price: i128,
    used: u32,
    ok: bool,
    /// Status, price and timestamp of each reading, in source order.
    readings: std::vec::Vec<(ReadingStatus, i128, u64)>,
}

/// A trillion dollars a unit: no reading above it can be a market price.
const ABSURD_ABOVE: i128 = 1_000_000_000_000 * ONE;

/// The price rule as the README states it, written without looking at the contract's loops:
/// drop missing and stale readings and any reading above a trillion dollars, drop those further
/// than max_dev from the median of the rest, and take the median of what is left if at least
/// `quorum` remain.
fn model(srcs: &[Src], now: u64, rule: Rule) -> Verdict {
    let mut readings = std::vec::Vec::new();
    for s in srcs {
        let r = match s.kind {
            Kind::Says if s.price > 0 => {
                let ts = if s.ts > 100_000_000_000 { s.ts / 1_000 } else { s.ts };
                let p = if s.decimals <= 14 {
                    s.price.checked_mul(10i128.pow(14 - s.decimals)).unwrap_or(0)
                } else {
                    s.price / 10i128.pow(s.decimals - 14)
                };
                let fresh = if ts <= now { now - ts <= rule.max_age } else { ts - now <= 60 };
                let status = if p <= 0 {
                    ReadingStatus::Missing
                } else if p > ABSURD_ABOVE {
                    ReadingStatus::Outlier
                } else if fresh {
                    ReadingStatus::Used
                } else {
                    ReadingStatus::Stale
                };
                (status, p, ts)
            }
            _ => (ReadingStatus::Missing, 0, 0),
        };
        readings.push(r);
    }
    let med = |xs: &mut std::vec::Vec<i128>| -> i128 {
        xs.sort();
        let n = xs.len();
        match n {
            0 => 0,
            _ if n % 2 == 1 => xs[n / 2],
            _ => (xs[n / 2 - 1] + xs[n / 2]) / 2,
        }
    };
    let mut fresh: std::vec::Vec<i128> = readings.iter().filter(|r| r.0 == ReadingStatus::Used).map(|r| r.1).collect();
    let m0 = med(&mut fresh);
    let mut kept = std::vec::Vec::new();
    for r in readings.iter_mut() {
        if r.0 != ReadingStatus::Used {
            continue;
        }
        let far = rule.max_dev_bps > 0 && (r.1 - m0).abs() * 10_000 > m0 * rule.max_dev_bps as i128;
        if far {
            r.0 = ReadingStatus::Outlier;
        } else {
            kept.push(r.1);
        }
    }
    let used = kept.len() as u32;
    let ok = used >= rule.quorum && used > 0;
    Verdict { price: if ok { med(&mut kept) } else { 0 }, used, ok, readings }
}

// ───────────────────────────── the contract side ─────────────────────────────

struct Board {
    env: Env,
    tw: TripwireClient<'static>,
    feeds: std::vec::Vec<Address>,
    token: Address,
}

impl Board {
    fn new() -> Board {
        let env = env();
        env.mock_all_auths();
        let admin = Address::generate(&env);
        let router = Address::generate(&env);
        let tw = TripwireClient::new(&env, &env.register(Tripwire, (admin, router.clone(), router)));
        let feeds = (0..5).map(|_| env.register(AnyOracle, ())).collect();
        let token = Address::generate(&env);
        Board { env, tw, feeds, token }
    }

    /// Sets the feeds to `srcs` (in order), makes them the token's market, and asks for its health.
    fn health(&self, srcs: &[Src], rule: Rule) -> Health {
        let mut inputs = Vec::new(&self.env);
        for (i, s) in srcs.iter().enumerate() {
            let reading = match s.kind {
                Kind::Says => Some(PriceData { price: s.price, timestamp: s.ts }),
                _ => None,
            };
            AnyOracleClient::new(&self.env, &self.feeds[i]).put(&s.decimals, &reading, &matches!(s.kind, Kind::Broken));
            inputs.push_back(SourceInput { oracle: self.feeds[i].clone(), asset: Asset::Other(symbol_short!("X")) });
        }
        self.env.mock_all_auths();
        self.tw.set_market(&self.token, &inputs, &rule.quorum, &rule.max_age, &rule.max_dev_bps);
        self.tw.health(&self.token)
    }
}

fn verdict(h: &Health) -> Verdict {
    Verdict {
        price: h.price,
        used: h.used,
        ok: h.ok,
        readings: h.readings.iter().map(|r| (r.status, r.price, r.timestamp)).collect(),
    }
}

/// A timestamp for a reading of the given freshness, sometimes in milliseconds.
fn stamp(r: &mut Rng, now: u64, max_age: u64) -> u64 {
    let s = match r.below(6) {
        0 | 1 => now - r.below(max_age + 1),          // fresh
        2 => now - max_age,                           // fresh, at the limit
        3 => now - max_age - 1 - r.below(100_000),    // stale
        4 => now + 1 + r.below(60),                   // a little ahead: clocks differ
        _ => now + 61 + r.below(10_000),              // too far ahead
    };
    if r.chance(20) {
        s * 1_000
    } else {
        s
    }
}

/// A plausible-to-absurd price, in 14 decimals: near the peg most of the time, sometimes far off.
fn any_price(r: &mut Rng) -> i128 {
    match r.below(10) {
        0..=5 => r.range(usd(0.80), usd(1.20)),
        6 => r.range(usd(0.99), usd(1.01)),
        7 => r.range(1, usd(0.01)),
        8 => r.range(usd(1.5), usd(1_000_000.0)),
        _ => r.range(-usd(1.0), 0),
    }
}

/// A raw reading no market could give, in any feed's decimals: from 10^20 up to i128::MAX.
fn absurd(r: &mut Rng) -> i128 {
    match r.below(4) {
        0 => i128::MAX,
        1 => i128::MAX - r.range(0, 1_000_000),
        _ => 10i128.pow(20 + r.below(18) as u32) * r.range(1, 17),
    }
}

fn any_case(r: &mut Rng, now: u64) -> (std::vec::Vec<Src>, Rule) {
    let n = 1 + r.below(5) as usize;
    let rule = Rule {
        quorum: 1 + r.below(n as u64) as u32,
        max_age: r.pick(&[60, 3_600, 86_400]),
        max_dev_bps: r.pick(&[0, 50, 200, 1_000, 5_000]),
    };
    let srcs = (0..n)
        .map(|_| {
            let decimals = r.pick(&[0, 6, 7, 8, 14, 18]);
            let kind = match r.below(10) {
                0 => Kind::Silent,
                1 => Kind::Broken,
                _ => Kind::Says,
            };
            let price = if r.chance(8) { absurd(r) } else { raw(any_price(r), decimals) };
            Src { kind, decimals, price, ts: stamp(r, now, rule.max_age) }
        })
        .collect();
    (srcs, rule)
}

// ───────────────────────────── the price rule ─────────────────────────────

#[test]
fn health_matches_the_model_and_ignores_source_order() {
    let mut board = Board::new();
    for seed in 0..cases(1_500) {
        if seed % 250 == 249 {
            board = Board::new(); // keep each environment small
        }
        let mut r = Rng::new(seed);
        let (srcs, rule) = any_case(&mut r, T0);
        let want = model(&srcs, T0, rule);
        let got = verdict(&board.health(&srcs, rule));
        assert_eq!(got, want, "seed {seed}: {srcs:?} {rule:?}");

        // the same sources in another order: same price, same verdict
        let mut turned = srcs.clone();
        turned.rotate_left(r.below(srcs.len() as u64) as usize);
        turned.reverse();
        let h = board.health(&turned, rule);
        assert_eq!((h.price, h.used, h.ok), (want.price, want.used, want.ok), "seed {seed}: order changed the verdict");
    }
}

#[test]
fn a_lying_minority_can_neither_move_nor_stop_the_price() {
    let mut board = Board::new();
    for seed in 0..cases(1_500) {
        if seed % 250 == 249 {
            board = Board::new();
        }
        let mut r = Rng::new(1_000_000 + seed);
        let n = 1 + r.below(5) as usize;
        let honest = n / 2 + 1 + r.below((n - n / 2) as u64) as usize; // a strict majority
        let max_dev_bps = r.pick(&[50u32, 200, 1_000]);
        let rule = Rule { quorum: 1 + r.below(honest as u64) as u32, max_age: 3_600, max_dev_bps };

        // honest feeds agree within the deviation limit, around wherever the coin really is
        let lo = r.range(usd(0.50), usd(1.20));
        let hi = lo + r.range(0, lo * max_dev_bps as i128 / 10_000);
        let mut srcs = std::vec::Vec::new();
        for _ in 0..honest {
            // 14 or 18 decimals: no rounding, so the honest range is exact
            let decimals = r.pick(&[14, 18]);
            srcs.push(Src { kind: Kind::Says, decimals, price: raw(r.range(lo, hi), decimals), ts: T0 - r.below(3_600) });
        }
        // liars say anything, fresh, in any decimals, up to the largest number a feed can send
        for _ in honest..n {
            let decimals = r.pick(&[6, 7, 8, 14, 18]);
            let lie = match r.below(5) {
                0 => raw(r.range(1, usd(0.5)), decimals),
                1 => raw(r.range(lo - lo / 10, hi + hi / 10), decimals),
                2 => raw(r.range(usd(2.0), usd(1_000_000.0)), decimals),
                3 => raw(r.range(lo, hi) / 2, decimals),
                _ => absurd(&mut r),
            };
            srcs.push(Src { kind: Kind::Says, decimals, price: lie.max(1), ts: T0 });
        }
        // the liars may sit anywhere in the list
        let k = r.below(n as u64) as usize;
        srcs.rotate_left(k);

        let h = board.health(&srcs, rule);
        assert!(h.ok, "seed {seed}: {} honest of {n} feeds, quorum {}, yet no decision", honest, rule.quorum);
        assert!(lo <= h.price && h.price <= hi, "seed {seed}: price {} left the honest range {lo}..{hi}", h.price);
    }
}

/// The same promise at the very edge: one feed sending the largest numbers there are. The first
/// contract failed here: a reading above about 1.7e34 overflowed `dev * 10_000` in the outlier
/// check, so `health` trapped and no guard on that market could fire while the lie stood.
/// Since `MAX_PRICE`, such a reading is an outlier from the start, with or without the
/// deviation check; and when every feed sends one, the price is only unsure.
#[test]
fn even_an_absurd_lie_cannot_stop_the_price() {
    let board = Board::new();
    let edge = [tripwire::MAX_PRICE, tripwire::MAX_PRICE + 1, 10i128.pow(34), 2 * 10i128.pow(34), i128::MAX];
    let put = |prices: &[i128], quorum: u32, max_dev_bps: u32| {
        let mut inputs = Vec::new(&board.env);
        for (i, &price) in prices.iter().enumerate() {
            AnyOracleClient::new(&board.env, &board.feeds[i]).put(&14, &Some(PriceData { price, timestamp: T0 }), &false);
            inputs.push_back(SourceInput { oracle: board.feeds[i].clone(), asset: Asset::Other(symbol_short!("X")) });
        }
        board.env.mock_all_auths();
        board.tw.set_market(&board.token, &inputs, &quorum, &3_600, &max_dev_bps);
        board.tw.try_health(&board.token)
    };
    for lie in edge {
        for max_dev_bps in [0, 200] {
            let got = put(&[ONE, ONE, lie], 2, max_dev_bps);
            assert!(matches!(&got, Ok(Ok(h)) if h.ok && h.price == ONE), "one feed of three said {lie:e} (max_dev {max_dev_bps}): {got:?}");
        }
        // two feeds, no deviation check: the lie must not reach the median's sum
        let got = put(&[lie, ONE], 1, 0);
        let want = if lie > tripwire::MAX_PRICE { ONE } else { (lie + ONE) / 2 };
        assert!(matches!(&got, Ok(Ok(h)) if h.ok && h.price == want), "one feed of two said {lie:e}: {got:?}");
        // every feed lies: no decision, and no trap
        let got = put(&[lie, lie, lie], 1, 200);
        let want_ok = lie <= tripwire::MAX_PRICE;
        assert!(matches!(&got, Ok(Ok(h)) if h.ok == want_ok), "every feed said {lie:e}: {got:?}");
    }
}

#[test]
fn stale_missing_and_failing_feeds_never_count() {
    let mut board = Board::new();
    for seed in 0..cases(800) {
        if seed % 250 == 249 {
            board = Board::new();
        }
        let mut r = Rng::new(2_000_000 + seed);
        let (srcs, rule) = any_case(&mut r, T0);
        let h = board.health(&srcs, rule);
        for (i, s) in srcs.iter().enumerate() {
            let st = h.readings.get(i as u32).unwrap().status;
            let ts = if s.ts > 100_000_000_000 { s.ts / 1_000 } else { s.ts };
            let too_old = ts < T0 && T0 - ts > rule.max_age;
            let too_new = ts > T0 + 60;
            if !matches!(s.kind, Kind::Says) || s.price <= 0 || too_old || too_new {
                assert!(st != ReadingStatus::Used, "seed {seed}: source {i} ({s:?}) was used");
            }
        }
        assert!(h.used <= srcs.len() as u32);
        assert_eq!(h.ok, h.used >= rule.quorum && h.used > 0, "seed {seed}");
    }
}

// ───────────────────────────── the guard ─────────────────────────────

/// What the test believes about the guard.
#[derive(Clone, Copy, Debug, PartialEq)]
enum Expect {
    Watching,
    Armed(u64),
    Fired,
}

/// What happened to the guards of a run.
#[derive(Default, Debug)]
struct Tally {
    pokes: u32,
    /// Guards that sold all they could.
    fired: u32,
    /// Those of them that took more than one swap.
    in_parts: u32,
    /// Swaps that left something to sell.
    parts: u32,
    /// Swaps that went to an Aquarius pool.
    on_aquarius: u32,
    /// Those of them where the pool could not take everything, and those that gave change.
    ran_dry: u32,
    change: u32,
    reverted: u32,
}

#[test]
fn guards_fire_only_after_the_wait_and_never_below_the_floor() {
    const THREADS: u64 = 4;
    let mut t = Tally::default();
    std::thread::scope(|s| {
        let runs: std::vec::Vec<_> = (0..THREADS)
            .map(|first| {
                s.spawn(move || {
                    let mut t = Tally::default();
                    (first..cases(120)).step_by(THREADS as usize).for_each(|seed| live_a_guard(seed, &mut t));
                    t
                })
            })
            .collect();
        for run in runs {
            let r = run.join().expect("a guard broke a promise, see above");
            t.pokes += r.pokes;
            t.fired += r.fired;
            t.in_parts += r.in_parts;
            t.parts += r.parts;
            t.on_aquarius += r.on_aquarius;
            t.ran_dry += r.ran_dry;
            t.change += r.change;
            t.reverted += r.reverted;
        }
    });
    // the generator must reach every outcome, or the test proves little
    println!("{t:?}");
    assert!(t.fired > t.in_parts && t.in_parts > 0 && t.parts > 0 && t.reverted > 0);
    assert!(t.on_aquarius > 0 && t.on_aquarius < t.fired + t.parts);
    assert!(t.ran_dry > 0 && t.change > 0);
}

/// One guard, 40 random steps, a poke after each.
fn live_a_guard(seed: u64, t: &mut Tally) {
    let mut r = Rng::new(3_000_000 + seed);
    let env = env();
    env.mock_all_auths();
    let admin = Address::generate(&env);
    let feed_admin = Address::generate(&env);
    let owner = Address::generate(&env);
    let keeper = Address::generate(&env);
    let issuer = Address::generate(&env);
    let watch = env.register_stellar_asset_contract_v2(issuer.clone()).address();
    let exit = env.register_stellar_asset_contract_v2(issuer).address();
    let router_id = env.register(MockRouter, ());
    let router = MockRouterClient::new(&env, &router_id);
    StellarAssetClient::new(&env, &exit).mint(&router_id, &(10_000_000 * UNIT));
    let feeds: std::vec::Vec<DemoOracleClient> = (0..3)
        .map(|_| {
            let id = env.register(DemoOracle, (feed_admin.clone(), OAsset::Other(symbol_short!("USD")), 14u32, 300u32, false));
            DemoOracleClient::new(&env, &id)
        })
        .collect();
    let aquarius_id = env.register(MockAquarius, ());
    let tw_id = env.register(Tripwire, (admin, router_id.clone(), aquarius_id.clone()));
    let tw = TripwireClient::new(&env, &tw_id);
    let set = |i: usize, token: &Address, p: i128| {
        env.mock_all_auths();
        feeds[i].set_price(&feed_admin, &OAsset::Stellar(token.clone()), &p);
    };
    for coin in [&watch, &exit] {
        for i in 0..3 {
            set(i, coin, ONE);
        }
        let mut src = Vec::new(&env);
        for f in feeds.iter() {
            src.push_back(SourceInput { oracle: f.address.clone(), asset: Asset::Stellar(coin.clone()) });
        }
        tw.set_market(coin, &src, &2, &600, &200);
    }
    let balance = r.range(1, 2_000) * UNIT;
    StellarAssetClient::new(&env, &watch).mint(&owner, &balance);

    // none, one or two pools on Aquarius as well
    let others: std::vec::Vec<MockPoolClient> = (0..r.below(3))
        .map(|_| {
            let id = env.register(MockPool, (watch.clone(), exit.clone()));
            StellarAssetClient::new(&env, &exit).mint(&id, &(10_000_000 * UNIT));
            MockAquariusClient::new(&env, &aquarius_id).list(&id);
            MockPoolClient::new(&env, &id)
        })
        .collect();
    let mut named = Vec::new(&env);
    others.iter().for_each(|p| named.push_back(p.address.clone()));

    let g = NewGuard {
        watch: watch.clone(),
        exit: exit.clone(),
        path: vec![&env, watch.clone(), exit.clone()],
        pools: named,
        trigger: r.range(usd(0.90), usd(0.99)),
        confirm_secs: r.pick(&[0, 30, 120, 600]),
        max_slippage_bps: r.pick(&[100, 300, 500]),
        tip_bps: r.pick(&[0, 10, 50]),
        cap: r.range(1, 2_000) * UNIT,
        expiration_ledger: 100_000,
    };
    let id = tw.create_guard(&owner, &g);

    let mut expect = Expect::Watching;
    let mut level = ONE; // where the honest feeds are
    let mut sold = (0, 0, 0, 0u32); // coins in, paid to the owner, tips, swaps
    let pools = r.chance(60); // or a flat rate for any amount
    let (mut rate, mut pool) = (1_000, (1, 1));
    // what each Aquarius pool holds, whether it is paused, and the most it takes before it runs dry
    let mut held = std::vec![((0i128, 0i128), false, i128::MAX); others.len()];
    let mut allowed = g.cap;
    for step in 0..40 {
        // time passes, prices move
        let dt = r.pick(&[0u64, 5, 20, 60, 200, 700]);
        let l = env.ledger().get();
        env.ledger().set_timestamp(l.timestamp + dt);
        env.ledger().set_sequence_number(l.sequence_number + (dt / 5) as u32 + 1);
        if r.chance(70) {
            level = (level + r.range(-usd(0.04), usd(0.04))).clamp(usd(0.80), usd(1.05));
            for i in 0..3 {
                if r.chance(85) {
                    set(i, &watch, (level + r.range(-usd(0.003), usd(0.003))).max(1));
                }
            }
            if r.chance(15) {
                set(r.below(3) as usize, &watch, r.range(1, usd(3.0))); // one feed lies
            }
        }
        if r.chance(30) {
            let e = if r.chance(25) { r.range(usd(0.80), usd(1.00)) } else { ONE };
            for i in 0..3 {
                set(i, &exit, e);
            }
        }
        if !pools {
            rate = r.range(800, 1_050);
            router.set_rate(&rate, &1_000);
        } else if step == 0 || r.chance(60) {
            // traders bring a pool of any depth near the feeds' price
            let depth = balance * r.pick(&[1, 5, 20, 200]);
            pool = (depth, depth * r.range(960, 1_030) / 1_000 * level / ONE);
            router.set_pool(&pool.0, &pool.1);
        }
        for (p, h) in others.iter().zip(held.iter_mut()) {
            if step == 0 || r.chance(60) {
                let depth = balance * r.pick(&[1, 5, 20, 200]);
                let limit = match r.below(10) {
                    0..=2 => balance * r.range(1, 120) / 100,
                    3..=4 => balance.min(g.cap - sold.0) * 9_995 / 10_000, // dry at the very end
                    _ => i128::MAX,
                };
                *h = ((depth, depth * r.range(960, 1_030) / 1_000 * level / ONE), r.chance(20), limit);
                p.set_limit(&limit);
                p.set_reserve(&watch, &h.0 .0);
                p.set_reserve(&exit, &h.0 .1);
                p.pause(&h.1);
            }
        }

        // what should happen, from the contract's own reads
        let now = env.ledger().timestamp();
        let hw = tw.health(&watch);
        let he = tw.health(&exit);
        let owner_watch = TokenClient::new(&env, &watch).balance(&owner);
        let owner_exit = TokenClient::new(&env, &exit).balance(&owner);
        let keeper_exit = TokenClient::new(&env, &exit).balance(&keeper);

        let all = owner_watch.min(g.cap - sold.0).min(allowed);
        // the first of all, a half, a quarter … some venue takes at the floor, where it pays most
        let floor = |amount: i128| {
            amount * hw.price / he.price.max(1) * (10_000 - g.max_slippage_bps as i128) / 10_000
        };
        let pays = |(x, y): (i128, i128), amount: i128, after_fee: i128| {
            y * (amount * after_fee) / (x * 1_000 + amount * after_fee)
        };
        let part = (0..=10)
            .map(|halvings| {
                let amount = all >> halvings;
                let mut quote = if pools { pays(pool, amount, 997) } else { amount * rate / 1_000 };
                let mut at = None;
                for (i, (reserves, paused, limit)) in held.iter().enumerate() {
                    let q = pays(*reserves, amount.min(*limit), 999);
                    if !paused && q > quote {
                        (quote, at) = (q, Some(i));
                    }
                }
                (amount, quote, at)
            })
            .find(|(amount, quote, _)| floor(*amount) > 0 && *quote >= floor(*amount))
            // a pool that runs dry before the end is offered only what it takes; closer than 0.1%
            // it is offered all, and its change goes back to the owner
            .map(|(amount, quote, at)| {
                let Some(((x, y), _, limit)) = at.map(|i: usize| held[i]) else { return (amount, 0, quote, at) };
                let left = (y - quote) * 999;
                let need = (x * 1_000 * quote + left - 1) / left;
                let offer = if need < amount - amount / 1_000 { need } else { amount };
                let used = offer.min(limit);
                (offer, offer - used, pays((x, y), used, 999), at)
            });

        env.mock_auths(&[MockAuth {
            address: &keeper,
            invoke: &MockAuthInvoke { contract: &tw_id, fn_name: "poke", args: (id, keeper.clone()).into_val(&env), sub_invokes: &[] },
        }]);
        let got = tw.try_poke(&id, &keeper);
        t.pokes += 1;
        let ctx = format!("seed {seed} step {step}: {expect:?}, price {} ok {}, exit {} ok {}, now {now}", hw.price, hw.ok, he.price, he.ok);

        if expect == Expect::Fired {
            assert!(got.is_err(), "{ctx}: a fired guard was poked again");
            break;
        }
        let wants_fire = hw.ok
            && hw.price < g.trigger
            && match expect {
                Expect::Watching => g.confirm_secs == 0,
                Expect::Armed(at) => now >= at + g.confirm_secs,
                Expect::Fired => false,
            };
        if wants_fire {
            let healthy = he.ok && he.price >= g.trigger;
            if let Some((amount, change, quote, at)) = part.filter(|_| healthy) {
                let done = amount == all;
                assert_eq!(got, Ok(Ok(if done { PokeResult::Fired } else { PokeResult::FiredPart })), "{ctx}");
                assert_eq!(TokenClient::new(&env, &watch).balance(&owner), owner_watch - amount + change, "{ctx}: moved a wrong amount");
                let paid = TokenClient::new(&env, &exit).balance(&owner) - owner_exit;
                let tip = TokenClient::new(&env, &exit).balance(&keeper) - keeper_exit;
                let out = paid + tip;
                assert!(out == quote && out >= floor(amount), "{ctx}: swapped below the floor");
                allowed -= amount;
                t.ran_dry += (at.is_some_and(|i| held[i].2 < all) && amount < all) as u32;
                t.change += (change > 0) as u32;
                let amount = amount - change;
                let used = at.map_or(&mut pool, |i: usize| &mut held[i].0);
                *used = (used.0 + amount, used.1 - out);
                t.on_aquarius += at.is_some() as u32;
                assert_eq!(tip, out * g.tip_bps as i128 / 10_000, "{ctx}: keeper paid wrong");
                for coin in [&watch, &exit] {
                    assert_eq!(TokenClient::new(&env, coin).balance(&tw_id), 0, "{ctx}: coins left in Tripwire");
                }
                sold = (sold.0 + amount, sold.1 + paid, sold.2 + tip, sold.3 + 1);
                assert!(sold.0 <= g.cap, "{ctx}: moved more than the cap");
                let gd = tw.guard(&id);
                let Outcome::Fired(f) = gd.outcome else { panic!("{ctx}: no record") };
                assert_eq!((f.amount_in, f.amount_out, f.tip, f.parts), sold, "{ctx}: wrong totals");
                assert_eq!((f.price, f.at), (hw.price, now), "{ctx}");
                if done {
                    assert_eq!(gd.state, GuardState::Fired, "{ctx}");
                    expect = Expect::Fired;
                    t.fired += 1;
                    t.in_parts += (sold.3 > 1) as u32;
                } else {
                    let at = if let Expect::Armed(at) = expect { at } else { now };
                    assert_eq!((gd.state, gd.armed_at), (GuardState::Armed, at), "{ctx}");
                    expect = Expect::Armed(at);
                    t.parts += 1;
                }
            } else {
                // a failed swap changes nothing: no coins move, the guard stays as it was
                assert!(got.is_err(), "{ctx}: should have reverted");
                assert_eq!(TokenClient::new(&env, &watch).balance(&owner), owner_watch, "{ctx}");
                let st = tw.guard(&id).state;
                assert_eq!(st, if matches!(expect, Expect::Armed(_)) { GuardState::Armed } else { GuardState::Watching }, "{ctx}");
                t.reverted += 1;
            }
            continue;
        }
        let want = if !hw.ok {
            PokeResult::Unsure
        } else if hw.price >= g.trigger {
            match expect {
                Expect::Armed(_) => {
                    expect = Expect::Watching;
                    PokeResult::Disarmed
                }
                _ => PokeResult::Healthy,
            }
        } else {
            match expect {
                Expect::Watching => {
                    expect = Expect::Armed(now);
                    PokeResult::Armed
                }
                _ => PokeResult::Waiting,
            }
        };
        assert_eq!(got, Ok(Ok(want)), "{ctx}");
        assert_eq!(TokenClient::new(&env, &watch).balance(&owner), owner_watch, "{ctx}: coins moved without firing");
        let gd = tw.guard(&id);
        match expect {
            Expect::Watching => assert_eq!((gd.state, gd.armed_at), (GuardState::Watching, 0), "{ctx}"),
            Expect::Armed(at) => assert_eq!((gd.state, gd.armed_at), (GuardState::Armed, at), "{ctx}"),
            Expect::Fired => unreachable!(),
        }
    }
}
