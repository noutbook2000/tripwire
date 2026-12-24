//! Runs guards through the days USDC broke: March 10-13, 2023, minute by minute, on what it really
//! traded for on Kraken, Bitstamp and Bitfinex (`web/src/data/usdc-march-2023.txt`, made by
//! `scripts/usdc-march-2023.mjs`). Each exchange stands in for one oracle.
//!
//! The answers are kept in `usdc-march-2023-guards.txt` next to it. The site's "March 2023" page has
//! its own copy of the rule, and `npm test` in `web/` holds it to the same answers. To write them again:
//!   TRIPWIRE_WRITE=1 cargo test -p tripwire --test march

#[path = "common/router.rs"]
mod router;

use router::{MockRouter, MockRouterClient};
use soroban_sdk::{
    contract, contractimpl, symbol_short,
    testutils::{Address as _, EnvTestConfig, Ledger},
    token::{StellarAssetClient, TokenClient},
    vec, Address, Env, Vec,
};
use tripwire::{Asset, GuardState, NewGuard, Outcome, PokeResult, PriceData, SourceInput, Tripwire, TripwireClient, ONE};

const DATA: &str = include_str!("../../../web/src/data/usdc-march-2023.txt");
const ANSWERS: &str = concat!(env!("CARGO_MANIFEST_DIR"), "/../../web/src/data/usdc-march-2023-guards.txt");
const UNIT: i128 = 10_000_000;
const HELD: i128 = 1_000 * UNIT;
/// The line in thousandths of a dollar, and the wait in seconds.
const GUARDS: [(i128, u64); 15] = [
    (995, 120), (990, 120), (980, 120), (970, 120), (960, 120), (950, 120), (940, 120), (930, 120), (920, 120), (910, 120), (900, 120),
    (970, 30), (970, 600), (950, 600), (900, 600),
];

/// An exchange as a SEP-40 feed: its last trade, with five decimals.
#[contract]
pub struct Exchange;

#[contractimpl]
impl Exchange {
    pub fn trade(env: Env, price: i128) {
        let at = env.ledger().timestamp();
        env.storage().instance().set(&symbol_short!("last"), &PriceData { price, timestamp: at });
    }
    pub fn decimals(_env: Env) -> u32 {
        5
    }
    pub fn lastprice(env: Env, _asset: Asset) -> Option<PriceData> {
        env.storage().instance().get(&symbol_short!("last"))
    }
}

struct Held {
    line: i128,
    wait: u64,
    id: u64,
    owner: Address,
    fired: Option<(u64, i128)>,
}

#[test]
fn guards_through_the_days_usdc_broke() {
    let mut rows = DATA.lines().filter(|l| !l.starts_with('#'));
    let head: std::vec::Vec<&str> = rows.next().unwrap().split(' ').collect();
    let from: u64 = head[1].parse().unwrap();

    let env = Env::new_with_config(EnvTestConfig { capture_snapshot_at_drop: false });
    env.cost_estimate().budget().reset_unlimited();
    env.mock_all_auths();
    env.ledger().set_timestamp(from);
    let admin = Address::generate(&env);
    let keeper = Address::generate(&env);
    let coin = || env.register_stellar_asset_contract_v2(Address::generate(&env)).address();
    let (usdc, safe) = (coin(), coin());
    let pool = env.register(MockRouter, ());
    let router = MockRouterClient::new(&env, &pool);
    StellarAssetClient::new(&env, &safe).mint(&pool, &(1_000_000 * UNIT));
    let tw = TripwireClient::new(&env, &env.register(Tripwire, (admin, pool.clone(), pool.clone())));
    let feed = || ExchangeClient::new(&env, &env.register(Exchange, ()));
    let (exchanges, steady) = ([feed(), feed(), feed()], feed());
    let source = |f: &ExchangeClient| SourceInput { oracle: f.address.clone(), asset: Asset::Other(symbol_short!("USDC")) };
    let sources = Vec::from_iter(&env, exchanges.iter().map(source));
    // the demo's rule, but a trade counts for ten minutes only
    tw.set_market(&usdc, &sources, &2, &600, &200);
    steady.trade(&100_000);
    tw.set_market(&safe, &vec![&env, source(&steady)], &1, &(7 * 86_400), &200);

    let mut guards: std::vec::Vec<Held> = GUARDS
        .iter()
        .map(|&(line, wait)| {
            let owner = Address::generate(&env);
            StellarAssetClient::new(&env, &usdc).mint(&owner, &HELD);
            let id = tw.create_guard(
                &owner,
                &NewGuard {
                    watch: usdc.clone(),
                    exit: safe.clone(),
                    path: vec![&env, usdc.clone(), safe.clone()],
                    pools: Vec::new(&env),
                    trigger: line * ONE / 1_000,
                    confirm_secs: wait,
                    max_slippage_bps: 100,
                    tip_bps: 0,
                    cap: HELD,
                    expiration_ledger: 100_000,
                },
            );
            Held { line, wait, id, owner, fired: None }
        })
        .collect();

    let mut got = std::vec::Vec::new();
    for (i, row) in rows.enumerate() {
        let now = from + (i as u64 + 1) * 60; // a minute's last trade is known when the minute is over
        env.ledger().set_timestamp(now);
        for (exchange, last) in exchanges.iter().zip(row.split(' ')) {
            if last != "." {
                exchange.trade(&last.parse().unwrap());
            }
        }
        let h = tw.health(&usdc);
        if now % 3_600 == 0 {
            got.push(format!("price {now} {}", if h.ok { (h.price / 100_000_000).to_string() } else { "unsure".into() }));
        }
        if !h.ok {
            continue;
        }
        // the pool pays half a percent less than the oracles say
        router.set_rate(&(h.price * 995 / 1_000), &ONE);
        for g in guards.iter_mut().filter(|g| g.fired.is_none()) {
            // like the keeper: only what is under its line, or was
            if h.price >= g.line * ONE / 1_000 && tw.guard(&g.id).state != GuardState::Armed {
                continue;
            }
            if tw.poke(&g.id, &keeper) == PokeResult::Fired {
                g.fired = Some((now, h.price));
            }
        }
    }

    for g in &guards {
        let line = format!("{}.{:03}", g.line / 1_000, g.line % 1_000);
        let left = TokenClient::new(&env, &usdc).balance(&g.owner);
        let paid = TokenClient::new(&env, &safe).balance(&g.owner);
        match g.fired {
            Some((at, price)) => {
                assert!(matches!(tw.guard(&g.id).outcome, Outcome::Fired(f) if f.at == at && f.price == price));
                assert!(price < g.line * ONE / 1_000 && left == 0, "line {line} fired at {price}, {left} left");
                assert!(paid >= HELD * price / ONE * 99 / 100, "line {line} was paid {paid}, under its floor");
                got.push(format!("guard {line} {} {at} {}", g.wait, price / 100_000_000));
            }
            None => {
                assert!(left == HELD && paid == 0, "line {line} never fired, yet its coins moved");
                got.push(format!("guard {line} {} never -", g.wait));
            }
        }
    }

    if std::env::var("TRIPWIRE_WRITE").is_ok() {
        let note = "# What the Tripwire contract does with usdc-march-2023.txt, written by contracts/tripwire/tests/march.rs.\n\
                    # price <time> <the price it trusts, in 1/1000000 of a dollar>\n\
                    # guard <line> <wait, s> <when it fired> <at what price>\n";
        std::fs::write(ANSWERS, format!("{note}{}\n", got.join("\n"))).unwrap();
    }
    let kept = std::fs::read_to_string(ANSWERS).unwrap();
    let want: std::vec::Vec<&str> = kept.lines().filter(|l| !l.starts_with('#')).collect();
    for (g, w) in got.iter().zip(&want) {
        assert_eq!(g, w);
    }
    assert_eq!(got.len(), want.len());
}
