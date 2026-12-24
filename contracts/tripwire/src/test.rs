extern crate std;

#[path = "../tests/common/aquarius.rs"]
mod aquarius;
#[path = "../tests/common/router.rs"]
mod router;

use super::*;
use aquarius::{MockAquarius, MockAquariusClient, MockPool, MockPoolClient};
use demo_oracle::{Asset as OAsset, DemoOracle, DemoOracleClient};
use router::{MockRouter, MockRouterClient};
use soroban_sdk::{
    contract, contractimpl, symbol_short,
    testutils::{Address as _, Events, Ledger, MockAuth, MockAuthInvoke},
    token::{StellarAssetClient, TokenClient},
    vec, Address, Env, Event, IntoVal, Vec,
};

// A SEP-40 feed that reports 8 decimals and millisecond timestamps (like some providers).
#[contract]
pub struct MsOracle;

#[contractimpl]
impl MsOracle {
    pub fn set(env: Env, price: i128, ts_ms: u64) {
        env.storage().instance().set(&symbol_short!("p"), &PriceData { price, timestamp: ts_ms });
    }
    pub fn decimals(_env: Env) -> u32 {
        8
    }
    pub fn lastprice(env: Env, _asset: Asset) -> Option<PriceData> {
        env.storage().instance().get(&symbol_short!("p"))
    }
}

// A feed that always fails.
#[contract]
pub struct BrokenOracle;

#[contractimpl]
impl BrokenOracle {
    pub fn decimals(_env: Env) -> u32 {
        14
    }
    pub fn lastprice(_env: Env, _asset: Asset) -> Option<PriceData> {
        panic!("down")
    }
}

// ───────────────────────────────────── fixture ─────────────────────────────────────

const T0: u64 = 1_800_000_000;
const UNIT: i128 = 10_000_000; // 7-decimal token unit

fn usd(cents: i128) -> i128 {
    ONE * cents / 100
}

struct Fx {
    env: Env,
    tw: TripwireClient<'static>,
    tw_id: Address,
    router: MockRouterClient<'static>,
    aquarius: MockAquariusClient<'static>,
    feeds: [DemoOracleClient<'static>; 3],
    feed_admin: Address,
    watch: Address,
    exit: Address,
    owner: Address,
    keeper: Address,
}

impl Fx {
    fn new() -> Fx {
        let env = Env::default();
        // native code costs more than the built contract; `tests/soroswap.rs` checks the real limits
        env.cost_estimate().budget().reset_unlimited();
        env.mock_all_auths();
        env.ledger().set_timestamp(T0);
        env.ledger().set_sequence_number(1_000);

        let admin = Address::generate(&env);
        let feed_admin = Address::generate(&env);
        let owner = Address::generate(&env);
        let keeper = Address::generate(&env);

        let issuer = Address::generate(&env);
        let watch = env.register_stellar_asset_contract_v2(issuer.clone()).address();
        let exit = env.register_stellar_asset_contract_v2(issuer).address();

        let router_id = env.register(MockRouter, ());
        let router = MockRouterClient::new(&env, &router_id);
        // pool holds exit coins to pay out
        StellarAssetClient::new(&env, &exit).mint(&router_id, &(1_000_000 * UNIT));

        let aquarius_id = env.register(MockAquarius, ());
        let aquarius = MockAquariusClient::new(&env, &aquarius_id);

        let mk = |env: &Env| {
            let id = env.register(
                DemoOracle,
                (feed_admin.clone(), OAsset::Other(symbol_short!("USD")), 14u32, 300u32, false),
            );
            DemoOracleClient::new(env, &id)
        };
        let feeds = [mk(&env), mk(&env), mk(&env)];

        let tw_id = env.register(Tripwire, (admin.clone(), router_id, aquarius_id));
        let tw = TripwireClient::new(&env, &tw_id);

        let fx = Fx { env, tw, tw_id, router, aquarius, feeds, feed_admin, watch, exit, owner, keeper };
        fx.set_all(&fx.watch.clone(), 100);
        fx.set_all(&fx.exit.clone(), 100);
        fx.tw.set_market(&fx.watch, &fx.sources(&fx.watch), &2, &3_600, &200);
        fx.tw.set_market(&fx.exit, &fx.sources(&fx.exit), &2, &3_600, &200);
        StellarAssetClient::new(&fx.env, &fx.watch).mint(&fx.owner, &(1_000 * UNIT));
        fx
    }

    fn sources(&self, token: &Address) -> Vec<SourceInput> {
        let mut v = Vec::new(&self.env);
        for f in self.feeds.iter() {
            v.push_back(SourceInput { oracle: f.address.clone(), asset: Asset::Stellar(token.clone()) });
        }
        v
    }

    fn set(&self, i: usize, token: &Address, cents: i128) {
        self.env.mock_all_auths();
        self.feeds[i].set_price(&self.feed_admin, &OAsset::Stellar(token.clone()), &usd(cents));
    }

    fn set_all(&self, token: &Address, cents: i128) {
        for i in 0..3 {
            self.set(i, token, cents);
        }
    }

    fn params(&self) -> NewGuard {
        NewGuard {
            watch: self.watch.clone(),
            exit: self.exit.clone(),
            path: vec![&self.env, self.watch.clone(), self.exit.clone()],
            pools: Vec::new(&self.env),
            trigger: usd(97),
            confirm_secs: 120,
            max_slippage_bps: 300,
            tip_bps: 10,
            cap: 600 * UNIT,
            expiration_ledger: 100_000,
        }
    }

    /// A pool of the two coins on Aquarius with `coins` of each.
    fn pool(&self, coins: i128) -> MockPoolClient<'static> {
        self.env.mock_all_auths();
        let id = self.env.register(MockPool, (self.watch.clone(), self.exit.clone()));
        self.aquarius.list(&id);
        let pool = MockPoolClient::new(&self.env, &id);
        for coin in [&self.watch, &self.exit] {
            StellarAssetClient::new(&self.env, coin).mint(&id, &(coins * UNIT));
            pool.set_reserve(coin, &(coins * UNIT));
        }
        pool
    }

    /// A guard of 600 coins that may use these pools, armed and past its wait, at 0.95.
    fn ready_with(&self, pools: &[&MockPoolClient]) -> u64 {
        self.env.mock_all_auths();
        let mut p = self.params();
        for pool in pools {
            p.pools.push_back(pool.address.clone());
        }
        let id = self.tw.create_guard(&self.owner, &p);
        self.wait_it_out(id);
        id
    }

    fn wait_it_out(&self, id: u64) {
        self.set_all(&self.watch, 95);
        assert_eq!(self.poke(id), PokeResult::Armed);
        self.advance(120);
        self.set_all(&self.watch, 95);
    }

    fn guard(&self) -> u64 {
        self.env.mock_all_auths();
        self.tw.create_guard(&self.owner, &self.params())
    }

    fn advance(&self, secs: u64) {
        let l = self.env.ledger().get();
        self.env.ledger().set_timestamp(l.timestamp + secs);
        self.env.ledger().set_sequence_number(l.sequence_number + (secs / 5) as u32);
    }

    /// Poke with only the keeper's signature mocked: the swap's nested transfer must be
    /// authorized by Tripwire itself, as on the real network.
    fn poke(&self, id: u64) -> PokeResult {
        self.env.mock_auths(&[MockAuth {
            address: &self.keeper,
            invoke: &MockAuthInvoke {
                contract: &self.tw_id,
                fn_name: "poke",
                args: (id, self.keeper.clone()).into_val(&self.env),
                sub_invokes: &[],
            },
        }]);
        self.tw.poke(&id, &self.keeper)
    }

    fn try_poke(&self, id: u64) -> bool {
        self.env.mock_auths(&[MockAuth {
            address: &self.keeper,
            invoke: &MockAuthInvoke {
                contract: &self.tw_id,
                fn_name: "poke",
                args: (id, self.keeper.clone()).into_val(&self.env),
                sub_invokes: &[],
            },
        }]);
        self.tw.try_poke(&id, &self.keeper).is_ok()
    }

    fn bal(&self, token: &Address, who: &Address) -> i128 {
        TokenClient::new(&self.env, token).balance(who)
    }
}

fn err(e: Error) -> soroban_sdk::Error {
    e.into()
}

// ───────────────────────────────────── health ─────────────────────────────────────

#[test]
fn health_is_the_median_of_fresh_feeds() {
    let fx = Fx::new();
    fx.set(0, &fx.watch, 99);
    fx.set(1, &fx.watch, 100);
    fx.set(2, &fx.watch, 101);
    let h = fx.tw.health(&fx.watch);
    assert!(h.ok);
    assert_eq!(h.price, usd(100));
    assert_eq!(h.used, 3);
}

#[test]
fn stale_feeds_are_ignored_and_quorum_is_enforced() {
    let fx = Fx::new();
    fx.advance(3_000);
    fx.set(0, &fx.watch, 100);
    fx.advance(1_000); // feeds 1 and 2 are now 4000 s old, max_age is 3600
    let h = fx.tw.health(&fx.watch);
    assert!(!h.ok);
    assert_eq!(h.used, 1);
    assert_eq!(h.readings.get(1).unwrap().status, ReadingStatus::Stale);
    fx.set(1, &fx.watch, 98);
    let h = fx.tw.health(&fx.watch);
    assert!(h.ok);
    assert_eq!(h.price, usd(99));
}

#[test]
fn one_lying_feed_is_dropped_as_an_outlier() {
    let fx = Fx::new();
    fx.set(2, &fx.watch, 50);
    let h = fx.tw.health(&fx.watch);
    assert!(h.ok);
    assert_eq!(h.price, usd(100));
    assert_eq!(h.readings.get(2).unwrap().status, ReadingStatus::Outlier);
}

#[test]
fn a_broken_feed_counts_as_missing_not_as_a_failure() {
    let fx = Fx::new();
    let broken = fx.env.register(BrokenOracle, ());
    let mut src = fx.sources(&fx.watch);
    src.push_back(SourceInput { oracle: broken, asset: Asset::Other(symbol_short!("X")) });
    fx.env.mock_all_auths();
    fx.tw.set_market(&fx.watch, &src, &2, &3_600, &200);
    let h = fx.tw.health(&fx.watch);
    assert!(h.ok);
    assert_eq!(h.readings.get(3).unwrap().status, ReadingStatus::Missing);
}

#[test]
fn eight_decimals_and_millisecond_timestamps_are_normalized() {
    let fx = Fx::new();
    let ms = fx.env.register(MsOracle, ());
    MsOracleClient::new(&fx.env, &ms).set(&99_500_000, &(T0 * 1_000));
    let src = vec![
        &fx.env,
        SourceInput { oracle: ms, asset: Asset::Other(symbol_short!("X")) },
    ];
    fx.env.mock_all_auths();
    fx.tw.set_market(&fx.watch, &src, &1, &3_600, &0);
    let h = fx.tw.health(&fx.watch);
    assert!(h.ok);
    assert_eq!(h.price, usd(995) / 10);
    assert_eq!(h.readings.get(0).unwrap().timestamp, T0);
}

// ───────────────────────────────────── guards ─────────────────────────────────────

#[test]
fn create_sets_a_capped_allowance_in_the_same_call() {
    let fx = Fx::new();
    let id = fx.guard();
    assert_eq!(id, 1);
    assert_eq!(TokenClient::new(&fx.env, &fx.watch).allowance(&fx.owner, &fx.tw_id), 600 * UNIT);
    let g = fx.tw.guard(&id);
    assert_eq!(g.state, GuardState::Watching);
    assert_eq!(g.watch_feed.sources.len(), 3);
    assert_eq!(fx.tw.guards_of(&fx.owner).len(), 1);
    assert_eq!(fx.tw.guard_count(), 1);
}

#[test]
fn create_rejects_bad_input() {
    let fx = Fx::new();
    fx.env.mock_all_auths();
    let mut p = fx.params();
    p.path = vec![&fx.env, fx.exit.clone(), fx.watch.clone()];
    assert_eq!(fx.tw.try_create_guard(&fx.owner, &p), Err(Ok(err(Error::BadPath))));

    let mut p = fx.params();
    p.trigger = 0;
    assert_eq!(fx.tw.try_create_guard(&fx.owner, &p), Err(Ok(err(Error::BadTrigger))));

    let mut p = fx.params();
    p.tip_bps = 101;
    assert_eq!(fx.tw.try_create_guard(&fx.owner, &p), Err(Ok(err(Error::BadLimits))));

    let mut p = fx.params();
    p.expiration_ledger = 1_000;
    assert_eq!(fx.tw.try_create_guard(&fx.owner, &p), Err(Ok(err(Error::BadExpiration))));

    let mut p = fx.params();
    p.exit = Address::generate(&fx.env);
    assert_eq!(fx.tw.try_create_guard(&fx.owner, &p), Err(Ok(err(Error::UnknownMarket))));

    fx.guard();
    fx.env.mock_all_auths();
    assert_eq!(fx.tw.try_create_guard(&fx.owner, &fx.params()), Err(Ok(err(Error::GuardExists))));
}

#[test]
fn healthy_price_does_nothing() {
    let fx = Fx::new();
    let id = fx.guard();
    assert_eq!(fx.poke(id), PokeResult::Healthy);
    assert_eq!(fx.tw.guard(&id).state, GuardState::Watching);
}

#[test]
fn depeg_arms_waits_then_fires() {
    let fx = Fx::new();
    let id = fx.guard();
    fx.set(0, &fx.watch, 93);
    fx.set(1, &fx.watch, 94);
    // feed 2 still says 1.00: median of 0.93/0.94/1.00 is 0.94, and 1.00 is an outlier
    assert_eq!(fx.poke(id), PokeResult::Armed);
    let g = fx.tw.guard(&id);
    assert_eq!(g.state, GuardState::Armed);
    assert_eq!(g.armed_at, T0);

    fx.advance(60);
    fx.set(0, &fx.watch, 93);
    fx.set(1, &fx.watch, 93);
    assert_eq!(fx.poke(id), PokeResult::Waiting);
    assert_eq!(fx.tw.preview(&id).fires_in, 60);

    // the pool pays 0.95 per coin; the oracles say 0.93, so the 3% bound is met
    fx.router.set_rate(&95, &100);
    fx.advance(60);
    fx.set(0, &fx.watch, 93);
    fx.set(1, &fx.watch, 93);
    let pv = fx.tw.preview(&id);
    assert_eq!(pv.amount_in, 600 * UNIT);
    assert_eq!(pv.fair_out, 558 * UNIT);
    assert_eq!(pv.quote_out, 570 * UNIT);
    assert_eq!(pv.fires_in, 0);

    assert_eq!(fx.poke(id), PokeResult::Fired);
    let out = 570 * UNIT;
    let tip = out * 10 / 10_000;
    assert_eq!(fx.bal(&fx.watch, &fx.owner), 400 * UNIT);
    assert_eq!(fx.bal(&fx.exit, &fx.owner), out - tip);
    assert_eq!(fx.bal(&fx.exit, &fx.keeper), tip);
    assert_eq!(fx.bal(&fx.watch, &fx.tw_id), 0);
    assert_eq!(fx.bal(&fx.exit, &fx.tw_id), 0);

    let g = fx.tw.guard(&id);
    assert_eq!(g.state, GuardState::Fired);
    let f = match g.outcome {
        Outcome::Fired(f) => f,
        Outcome::None => panic!("not fired"),
    };
    assert_eq!(f.amount_in, 600 * UNIT);
    assert_eq!(f.amount_out, out - tip);
    assert_eq!(f.price, usd(93));
    assert!(!fx.try_poke(id));
}

#[test]
fn zero_confirmation_fires_on_the_first_poke() {
    let fx = Fx::new();
    fx.env.mock_all_auths();
    let mut p = fx.params();
    p.confirm_secs = 0;
    let id = fx.tw.create_guard(&fx.owner, &p);
    fx.set_all(&fx.watch, 96);
    assert_eq!(fx.poke(id), PokeResult::Fired);
}

#[test]
fn recovery_disarms() {
    let fx = Fx::new();
    let id = fx.guard();
    fx.set_all(&fx.watch, 95);
    assert_eq!(fx.poke(id), PokeResult::Armed);
    fx.advance(30);
    fx.set_all(&fx.watch, 99);
    assert_eq!(fx.poke(id), PokeResult::Disarmed);
    assert_eq!(fx.tw.guard(&id).armed_at, 0);
    assert_eq!(fx.poke(id), PokeResult::Healthy);
}

#[test]
fn one_rogue_feed_cannot_fire() {
    let fx = Fx::new();
    let id = fx.guard();
    fx.set(0, &fx.watch, 40);
    assert_eq!(fx.poke(id), PokeResult::Healthy);
}

#[test]
fn stale_data_means_unsure_not_fire() {
    let fx = Fx::new();
    let id = fx.guard();
    fx.set_all(&fx.watch, 90);
    fx.advance(4_000);
    assert_eq!(fx.poke(id), PokeResult::Unsure);
    assert_eq!(fx.tw.guard(&id).state, GuardState::Watching);
}

#[test]
fn will_not_flee_into_a_sinking_exit() {
    let fx = Fx::new();
    let id = fx.guard();
    fx.set_all(&fx.watch, 90);
    assert_eq!(fx.poke(id), PokeResult::Armed);
    fx.advance(120);
    fx.set_all(&fx.watch, 90);
    fx.set_all(&fx.exit, 92);
    assert!(!fx.try_poke(id));
    // the failed attempt changed nothing: still armed, coins still with the owner
    assert_eq!(fx.tw.guard(&id).state, GuardState::Armed);
    assert_eq!(fx.bal(&fx.watch, &fx.owner), 1_000 * UNIT);
}

#[test]
fn a_bad_pool_price_reverts_and_keeps_the_guard_armed() {
    let fx = Fx::new();
    let id = fx.guard();
    fx.set_all(&fx.watch, 95);
    fx.poke(id);
    fx.advance(120);
    fx.set_all(&fx.watch, 95);
    // pool pays 0.80, oracle fair value is 0.95 and the limit is 3%
    fx.router.set_rate(&80, &100);
    assert!(!fx.try_poke(id));
    assert_eq!(fx.tw.guard(&id).state, GuardState::Armed);
    assert_eq!(fx.bal(&fx.watch, &fx.owner), 1_000 * UNIT);
    // once the pool is sane again it goes through
    fx.router.set_rate(&94, &100);
    assert_eq!(fx.poke(id), PokeResult::Fired);
}

/// A guard of 600 coins, armed and past its wait, with the price at 0.95. The floor is 0.9215.
fn ready(fx: &Fx) -> u64 {
    let id = fx.guard();
    fx.wait_it_out(id);
    id
}

fn sold_by(fx: &Fx, id: u64) -> FireRecord {
    match fx.tw.guard(&id).outcome {
        Outcome::Fired(f) => f,
        Outcome::None => panic!("sold nothing"),
    }
}

#[test]
fn a_shallow_pool_takes_a_part_and_the_guard_stays_armed() {
    let fx = Fx::new();
    let id = ready(&fx);
    // 5,000 of each coin would pay 0.89 for all 600: too little. 0.94 for 300 is fine.
    fx.router.set_pool(&(5_000 * UNIT), &(5_000 * UNIT));
    let pv = fx.tw.preview(&id);
    assert_eq!((pv.amount_in, pv.part_in), (600 * UNIT, 300 * UNIT));
    assert!(pv.quote_out < pv.min_out);

    assert_eq!(fx.poke(id), PokeResult::FiredPart);
    let events = fx.env.events().all().filter_by_contract(&fx.tw_id);
    let f = sold_by(&fx, id);
    let part = GuardFired {
        id,
        owner: fx.owner.clone(),
        price: usd(95),
        amount_in: 300 * UNIT,
        amount_out: f.amount_out,
        tip: f.tip,
        keeper: fx.keeper.clone(),
        left: 300 * UNIT,
        at: Venue::Soroswap,
    };
    assert_eq!(events, std::vec![part.to_xdr(&fx.env, &fx.tw_id)]);
    assert_eq!((f.amount_in, f.amount_out + f.tip, f.parts), (300 * UNIT, pv.part_out, 1));
    assert_eq!(f.tip, pv.part_out * 10 / 10_000);
    assert_eq!(fx.bal(&fx.watch, &fx.owner), 700 * UNIT);
    assert_eq!(fx.bal(&fx.exit, &fx.owner), f.amount_out);
    assert_eq!(fx.bal(&fx.exit, &fx.keeper), f.tip);
    assert_eq!(fx.bal(&fx.watch, &fx.tw_id), 0);

    // still the owner's one live guard on this coin, armed since the same moment
    let g = fx.tw.guard(&id);
    assert_eq!((g.state, g.armed_at), (GuardState::Armed, T0));
    fx.env.mock_all_auths();
    assert_eq!(fx.tw.try_create_guard(&fx.owner, &fx.params()), Err(Ok(err(Error::GuardExists))));
}

#[test]
fn the_rest_leaves_as_the_pool_refills() {
    let fx = Fx::new();
    let id = ready(&fx);
    let refill = || fx.router.set_pool(&(5_000 * UNIT), &(5_000 * UNIT));
    refill();
    assert_eq!(fx.poke(id), PokeResult::FiredPart);
    // the pool's price is now under the floor for any size
    while fx.try_poke(id) {}
    let first = sold_by(&fx, id);
    assert!(first.amount_in < 600 * UNIT);
    let pv = fx.tw.preview(&id);
    assert_eq!((pv.part_in, pv.part_at), (0, Venue::None));

    // an allowance the owner raises elsewhere does not raise the cap
    fx.env.mock_all_auths();
    TokenClient::new(&fx.env, &fx.watch).approve(&fx.owner, &fx.tw_id, &(1_000 * UNIT), &100_000);
    refill();
    while fx.tw.guard(&id).state == GuardState::Armed {
        if !fx.try_poke(id) {
            refill();
        }
    }
    let f = sold_by(&fx, id);
    assert_eq!(f.amount_in, 600 * UNIT);
    assert!(f.parts > first.parts);
    // the totals are what the owner and the keeper really got, and the cap held over all parts
    assert_eq!(fx.bal(&fx.watch, &fx.owner), 400 * UNIT);
    assert_eq!(fx.bal(&fx.exit, &fx.owner), f.amount_out);
    assert_eq!(fx.bal(&fx.exit, &fx.keeper), f.tip);
    assert!(f.amount_out + f.tip >= 600 * UNIT * 95 / 100 * 97 / 100);
    assert_eq!(fx.tw.guard(&id).state, GuardState::Fired);
    assert!(!fx.try_poke(id));
    fx.guard();
}

#[test]
fn a_price_that_comes_back_after_a_part_keeps_the_rest() {
    let fx = Fx::new();
    let id = ready(&fx);
    fx.router.set_pool(&(5_000 * UNIT), &(5_000 * UNIT));
    assert_eq!(fx.poke(id), PokeResult::FiredPart);
    fx.set_all(&fx.watch, 99);
    assert_eq!(fx.poke(id), PokeResult::Disarmed);
    assert_eq!(fx.bal(&fx.watch, &fx.owner), 700 * UNIT);

    // under the line again: it waits in full again, and only the rest is still guarded
    fx.set_all(&fx.watch, 95);
    fx.router.set_rate(&95, &100);
    assert_eq!(fx.poke(id), PokeResult::Armed);
    assert_eq!(fx.poke(id), PokeResult::Waiting);
    fx.advance(120);
    fx.set_all(&fx.watch, 95);
    assert_eq!(fx.tw.preview(&id).amount_in, 300 * UNIT);
    assert_eq!(fx.poke(id), PokeResult::Fired);
    assert_eq!(fx.bal(&fx.watch, &fx.owner), 400 * UNIT);
    let f = sold_by(&fx, id);
    assert_eq!((f.amount_in, f.parts), (600 * UNIT, 2));
}

#[test]
fn cancelling_after_a_part_revokes_the_rest() {
    let fx = Fx::new();
    let id = ready(&fx);
    fx.router.set_pool(&(5_000 * UNIT), &(5_000 * UNIT));
    assert_eq!(fx.poke(id), PokeResult::FiredPart);
    fx.env.mock_all_auths();
    fx.tw.cancel_guard(&id);
    assert_eq!(TokenClient::new(&fx.env, &fx.watch).allowance(&fx.owner, &fx.tw_id), 0);
    assert_eq!(fx.tw.guard(&id).state, GuardState::Cancelled);
    assert_eq!(sold_by(&fx, id).amount_in, 300 * UNIT); // the record of what was sold stays
    fx.router.set_rate(&95, &100);
    assert!(!fx.try_poke(id));
    assert_eq!(fx.bal(&fx.watch, &fx.owner), 700 * UNIT);
}

#[test]
fn a_pool_that_pays_less_than_it_quoted_is_refused() {
    let fx = Fx::new();
    let id = ready(&fx);
    fx.router.set_rate(&95, &100);
    fx.router.set_short(&400);
    assert!(fx.tw.preview(&id).part_in > 0);
    assert!(!fx.try_poke(id));
    assert_eq!(fx.bal(&fx.watch, &fx.owner), 1_000 * UNIT);
    assert_eq!(fx.tw.guard(&id).state, GuardState::Armed);
}

// ───────────────────────────────────── two venues ─────────────────────────────────────

fn on(pool: &MockPoolClient) -> Venue {
    Venue::Aquarius(pool.address.clone())
}

#[test]
fn sells_where_it_pays_more() {
    for (soroswap, on_aquarius) in [(95, true), (101, false)] {
        let fx = Fx::new();
        let pool = fx.pool(1_000_000);
        let id = fx.ready_with(&[&pool]);
        fx.router.set_rate(&soroswap, &100);
        let pv = fx.tw.preview(&id);
        assert_eq!(pv.part_at, if on_aquarius { on(&pool) } else { Venue::Soroswap });
        assert_eq!((pv.part_in, pv.part_out), (600 * UNIT, pv.quote_out));

        assert_eq!(fx.poke(id), PokeResult::Fired);
        let f = sold_by(&fx, id);
        assert_eq!((f.amount_in, f.amount_out + f.tip), (600 * UNIT, pv.part_out));
        assert_eq!(fx.bal(&fx.exit, &fx.owner), f.amount_out);
        assert_eq!(fx.bal(&fx.exit, &fx.keeper), f.tip);
        let to_pool = fx.bal(&fx.watch, &pool.address) - 1_000_000 * UNIT;
        assert_eq!(to_pool, if on_aquarius { 600 * UNIT } else { 0 });
        for coin in [&fx.watch, &fx.exit] {
            assert_eq!(fx.bal(coin, &fx.tw_id), 0);
        }
    }
}

/// The parts of one guard go wherever the next one pays most, and the event says where.
#[test]
fn a_big_guard_drains_one_pool_and_goes_on_to_the_next() {
    let fx = Fx::new();
    let pool = fx.pool(5_000);
    let id = fx.ready_with(&[&pool]);
    fx.router.set_pool(&(5_000 * UNIT), &(5_000 * UNIT));
    let mut went = std::vec![];
    while fx.tw.guard(&id).state == GuardState::Armed {
        let pv = fx.tw.preview(&id);
        let got = fx.poke(id);
        let events = fx.env.events().all().filter_by_contract(&fx.tw_id);
        let f = sold_by(&fx, id);
        let tip = pv.part_out * 10 / 10_000;
        let at = pv.part_at;
        let fired = GuardFired {
            id,
            owner: fx.owner.clone(),
            price: usd(95),
            amount_in: pv.part_in,
            amount_out: pv.part_out - tip,
            tip,
            keeper: fx.keeper.clone(),
            left: 600 * UNIT - f.amount_in,
            at: at.clone(),
        };
        assert_eq!(events, std::vec![fired.to_xdr(&fx.env, &fx.tw_id)]);
        went.push(at == Venue::Soroswap);
        if got == PokeResult::Fired {
            break;
        }
    }
    // 300 to Aquarius (the smaller fee), and the other 300 to Soroswap: neither takes 600
    assert_eq!(went, [false, true]);
    assert_eq!(sold_by(&fx, id).amount_in, 600 * UNIT);
}

/// A pool with price ranges can run dry in the middle of a swap: it takes what it can, pays for
/// that and gives the rest back to the caller, which is this contract, not the owner.
#[test]
fn a_pool_that_runs_dry_is_given_only_what_it_takes() {
    let fx = Fx::new();
    let pool = fx.pool(1_000_000);
    pool.set_limit(&(585 * UNIT));
    let id = fx.ready_with(&[&pool]);
    fx.router.set_rate(&93, &100);
    // 584 for 600 would clear the floor of 0.9215, but the pool takes 585 of them
    let pv = fx.tw.preview(&id);
    assert!(pv.quote_out >= pv.min_out);
    assert_eq!((pv.part_in, pv.part_at.clone()), (585 * UNIT, on(&pool)));
    assert_eq!(fx.poke(id), PokeResult::FiredPart);
    let f = sold_by(&fx, id);
    assert_eq!((f.amount_in, f.amount_out + f.tip), (pv.part_in, pv.part_out));
    assert_eq!(fx.bal(&fx.watch, &fx.owner), 415 * UNIT);
    assert_eq!(fx.bal(&fx.watch, &fx.tw_id), 0);

    // the other 15 are still guarded, and leave through the other exchange
    pool.set_limit(&0);
    assert_eq!(fx.tw.preview(&id).part_at, Venue::Soroswap);
    assert_eq!(fx.poke(id), PokeResult::Fired);
    assert_eq!(fx.bal(&fx.watch, &fx.owner), 400 * UNIT);
}

/// If such a pool can't say beforehand how much it will take, its change goes to the owner.
#[test]
fn change_from_a_pool_goes_back_to_the_owner() {
    let fx = Fx::new();
    let pool = fx.pool(1_000_000);
    pool.set_limit(&(585 * UNIT));
    pool.set_mute();
    let id = fx.ready_with(&[&pool]);
    fx.router.set_rate(&0, &1);
    // coins someone sent to the contract by mistake are not change
    fx.env.mock_all_auths();
    StellarAssetClient::new(&fx.env, &fx.watch).mint(&fx.tw_id, &(7 * UNIT));

    assert_eq!(fx.poke(id), PokeResult::Fired);
    assert_eq!(sold_by(&fx, id).amount_in, 585 * UNIT);
    assert_eq!(fx.bal(&fx.watch, &fx.owner), 415 * UNIT);
    assert_eq!(fx.bal(&fx.watch, &fx.tw_id), 7 * UNIT);
}

#[test]
fn a_paused_pool_does_not_hold_up_the_exit() {
    let fx = Fx::new();
    let pool = fx.pool(1_000_000);
    let id = fx.ready_with(&[&pool]);
    fx.router.set_rate(&95, &100);
    pool.pause(&true);
    assert!(pool.estimate_swap(&0, &1, &6_000_000_000) > 5_700_000_000); // it still quotes more
    assert_eq!(fx.tw.preview(&id).part_at, Venue::Soroswap);
    assert_eq!(fx.poke(id), PokeResult::Fired);
    assert_eq!(sold_by(&fx, id).amount_in, 600 * UNIT);
}

/// And the other way round: with no Soroswap pool that pays, Aquarius alone is enough.
#[test]
fn aquarius_alone_is_enough() {
    let fx = Fx::new();
    let (small, big) = (fx.pool(100), fx.pool(1_000_000));
    let id = fx.ready_with(&[&small, &big]);
    fx.router.set_rate(&0, &1);
    assert_eq!(fx.tw.preview(&id).part_at, on(&big));
    assert_eq!(fx.poke(id), PokeResult::Fired);
    assert_eq!(fx.bal(&fx.watch, &big.address), 1_000_600 * UNIT);
}

#[test]
fn an_aquarius_pool_is_held_to_the_floor_too() {
    let fx = Fx::new();
    let pool = fx.pool(1_000_000);
    let id = fx.ready_with(&[&pool]);
    fx.router.set_rate(&0, &1);
    pool.set_short(&900); // pays 0.909 where the floor is 0.9215
    assert!(fx.tw.preview(&id).part_in > 0);
    assert!(!fx.try_poke(id));
    assert_eq!(fx.bal(&fx.watch, &fx.owner), 1_000 * UNIT);
    assert_eq!(fx.tw.guard(&id).state, GuardState::Armed);
}

#[test]
fn only_aquarius_pools_of_the_two_coins_can_be_named() {
    let fx = Fx::new();
    fx.env.mock_all_auths();
    let (a, b, c) = (fx.pool(100), fx.pool(100), fx.pool(100));
    // the same code and coins, but Aquarius never made it
    let fake = fx.env.register(MockPool, (fx.watch.clone(), fx.exit.clone()));
    // a real one, of another pair
    let other = fx.env.register(MockPool, (fx.watch.clone(), Address::generate(&fx.env)));
    fx.aquarius.list(&other);
    let make = |pools: &[&Address]| {
        let mut p = fx.params();
        for pool in pools {
            p.pools.push_back((*pool).clone());
        }
        fx.tw.try_create_guard(&fx.owner, &p)
    };
    for bad in [
        &[&fake][..],
        &[&other],
        &[&a.address, &fake],
        &[&a.address, &a.address],
        &[&a.address, &b.address, &c.address],
    ] {
        assert_eq!(make(bad), Err(Ok(err(Error::BadPool))));
    }
    assert_eq!(TokenClient::new(&fx.env, &fx.watch).allowance(&fx.owner, &fx.tw_id), 0);
    assert_eq!(make(&[&a.address, &b.address]), Ok(Ok(1)));
    assert_eq!(fx.tw.guard(&1).pools.len(), 2);
}

#[test]
fn moves_only_what_the_owner_still_has() {
    let fx = Fx::new();
    let id = fx.guard();
    fx.env.mock_all_auths();
    let other = Address::generate(&fx.env);
    TokenClient::new(&fx.env, &fx.watch).transfer(&fx.owner, &other, &(850 * UNIT));
    fx.set_all(&fx.watch, 90);
    fx.poke(id);
    fx.advance(120);
    fx.set_all(&fx.watch, 90);
    assert_eq!(fx.tw.preview(&id).amount_in, 150 * UNIT);
    assert_eq!(fx.poke(id), PokeResult::Fired);
    assert_eq!(fx.bal(&fx.watch, &fx.owner), 0);
}

#[test]
fn cancel_revokes_the_allowance() {
    let fx = Fx::new();
    let id = fx.guard();
    fx.env.mock_all_auths();
    fx.tw.cancel_guard(&id);
    assert_eq!(TokenClient::new(&fx.env, &fx.watch).allowance(&fx.owner, &fx.tw_id), 0);
    assert_eq!(fx.tw.guard(&id).state, GuardState::Cancelled);
    fx.set_all(&fx.watch, 50);
    assert!(!fx.try_poke(id));
    // a new guard on the same coin is allowed again
    fx.guard();
}

/// The owner signs the cancel (and the revoke inside it) when the wallet prepares the
/// transaction; the network runs it a few ledgers later. What was signed must still match.
#[test]
fn cancel_signed_earlier_still_lands_ledgers_later() {
    let fx = Fx::new();
    let id = fx.guard();
    let expiration = fx.params().expiration_ledger;
    fx.env.mock_auths(&[MockAuth {
        address: &fx.owner,
        invoke: &MockAuthInvoke {
            contract: &fx.tw_id,
            fn_name: "cancel_guard",
            args: (id,).into_val(&fx.env),
            sub_invokes: &[MockAuthInvoke {
                contract: &fx.watch,
                fn_name: "approve",
                args: (fx.owner.clone(), fx.tw_id.clone(), 0i128, expiration).into_val(&fx.env),
                sub_invokes: &[],
            }],
        },
    }]);
    fx.advance(10); // two ledgers pass between signing and running
    fx.tw.cancel_guard(&id);
    assert_eq!(fx.tw.guard(&id).state, GuardState::Cancelled);
    assert_eq!(TokenClient::new(&fx.env, &fx.watch).allowance(&fx.owner, &fx.tw_id), 0);
}

#[test]
fn expired_guard_is_not_live() {
    let fx = Fx::new();
    let id = fx.guard();
    fx.env.ledger().set_sequence_number(100_001);
    fx.set_all(&fx.watch, 50);
    assert!(!fx.try_poke(id));
}

#[test]
fn admin_changes_do_not_touch_existing_guards() {
    let fx = Fx::new();
    let id = fx.guard();
    fx.env.mock_all_auths();
    // admin swaps the market to a single feed it controls, then removes it
    let one = vec![&fx.env, fx.sources(&fx.watch).get(0).unwrap()];
    fx.tw.set_market(&fx.watch, &one, &1, &3_600, &0);
    fx.tw.remove_market(&fx.watch);
    assert_eq!(fx.tw.markets().len(), 1);
    // the guard still uses its own copy: three feeds, quorum two
    fx.set(0, &fx.watch, 10);
    assert_eq!(fx.poke(id), PokeResult::Healthy);
    assert_eq!(fx.tw.guard(&id).watch_feed.quorum, 2);
}

#[test]
fn poke_needs_the_keepers_signature() {
    let fx = Fx::new();
    let id = fx.guard();
    fx.env.set_auths(&[]);
    assert!(fx.tw.try_poke(&id, &fx.keeper).is_err());
}

#[test]
fn market_validation() {
    let fx = Fx::new();
    fx.env.mock_all_auths();
    let src = fx.sources(&fx.watch);
    assert_eq!(fx.tw.try_set_market(&fx.watch, &src, &4, &60, &0), Err(Ok(err(Error::BadQuorum))));
    assert_eq!(
        fx.tw.try_set_market(&fx.watch, &Vec::new(&fx.env), &1, &60, &0),
        Err(Ok(err(Error::BadSources)))
    );
    let mut dup = src.clone();
    dup.push_back(src.get(0).unwrap());
    assert_eq!(fx.tw.try_set_market(&fx.watch, &dup, &1, &60, &0), Err(Ok(err(Error::BadSources))));
}
