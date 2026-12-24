//! Runs a guard against the real Soroswap contracts, on this machine.
//!
//! `soroswap-testnet.txt` is a copy of testnet entries: Soroswap's router, factory and the DUSD/SAFE
//! pair, the demo coins and price feeds, with their code. `scripts/soroswap-copy.mjs` makes it again.
//! The guard runs from this source; to run the built contract instead, inside the network's limits:
//!   stellar contract build --package tripwire
//!   TRIPWIRE_WASM=$PWD/target/wasm32v1-none/release/tripwire.wasm cargo test -p tripwire --test soroswap

use demo_oracle::{Asset as OAsset, DemoOracleClient};
use soroban_ledger_snapshot::LedgerSnapshot;
use soroban_sdk::{
    contractclient,
    testutils::{Address as _, MockAuth, MockAuthInvoke},
    token::TokenClient,
    vec,
    xdr::{LedgerEntry, LedgerEntryData, LedgerEntryExt, LedgerKey, Limits, ReadXdr},
    Address, Bytes, Env, IntoVal, Vec,
};
use tripwire::{
    Asset, Error, GuardState, NewGuard, Outcome, PokeResult, RouterClient, SourceInput, Tripwire, TripwireClient, ONE,
};

const UNIT: i128 = 10_000_000;
/// What one transaction may use on testnet and mainnet.
const MAX_INSTRUCTIONS: u64 = 400_000_000;
const MAX_MEMORY: u64 = 41_943_040;

/// The demo coin's own mint, open to its admin only.
#[contractclient(name = "MintClient")]
#[allow(dead_code)]
trait Mint {
    fn mint(env: Env, to: Address, amount: i128);
}

fn network_id(passphrase: &str) -> [u8; 32] {
    let env = Env::default();
    env.crypto().sha256(&Bytes::from_slice(&env, passphrase.as_bytes())).to_array()
}

struct Net {
    env: Env,
    tw: TripwireClient<'static>,
    router: RouterClient<'static>,
    watch: Address,
    exit: Address,
    pair: Address,
    feeds: std::vec::Vec<DemoOracleClient<'static>>,
    owner: Address,
    keeper: Address,
}

impl Net {
    fn new() -> Net {
        let rows: std::vec::Vec<std::vec::Vec<&str>> =
            include_str!("soroswap-testnet.txt").lines().map(|l| l.split(' ').collect()).collect();
        let all = |kind: &'static str| rows.iter().filter(move |r| r[0] == kind);
        let ledger = all("ledger").next().unwrap();
        let mut copy = LedgerSnapshot {
            protocol_version: 30,
            sequence_number: ledger[1].parse().unwrap(),
            // pair addresses are derived from it
            network_id: network_id("Test SDF Network ; September 2015"),
            timestamp: ledger[2].parse().unwrap(),
            base_reserve: 5_000_000,
            min_persistent_entry_ttl: 120_960,
            min_temp_entry_ttl: 17_280,
            max_entry_ttl: 3_110_400,
            ..Default::default()
        };
        for r in all("entry") {
            let key = LedgerKey::from_xdr_base64(r[1], Limits::none()).unwrap();
            let data = LedgerEntryData::from_xdr_base64(r[2], Limits::none()).unwrap();
            let entry = LedgerEntry { last_modified_ledger_seq: 0, data, ext: LedgerEntryExt::V0 };
            let until = copy.sequence_number + 3_000_000;
            copy.ledger_entries.push((Box::new(key), (Box::new(entry), Some(until))));
        }
        let env = Env::from_ledger_snapshot(copy);
        env.mock_all_auths();
        env.cost_estimate().budget().reset_unlimited();
        let at = |kind: &'static str| Address::from_str(&env, all(kind).next().unwrap()[1]);
        let (router, pair, watch, exit) = (at("router"), at("pair"), at("watch"), at("exit"));
        let feeds: std::vec::Vec<DemoOracleClient> =
            all("feed").map(|r| DemoOracleClient::new(&env, &Address::from_str(&env, r[1]))).collect();

        let args = (Address::generate(&env), router.clone(), router.clone()); // no Aquarius here
        let id = match std::env::var("TRIPWIRE_WASM") {
            Ok(file) => env.register(std::fs::read(file).unwrap().as_slice(), args),
            Err(_) => env.register(Tripwire, args),
        };
        let net = Net {
            tw: TripwireClient::new(&env, &id),
            router: RouterClient::new(&env, &router),
            owner: Address::generate(&env),
            keeper: Address::generate(&env),
            watch,
            exit,
            pair,
            feeds,
            env,
        };
        for coin in [&net.watch, &net.exit] {
            net.price(coin, ONE);
            let mut from = Vec::new(&net.env);
            for f in &net.feeds {
                from.push_back(SourceInput { oracle: f.address.clone(), asset: Asset::Stellar(coin.clone()) });
            }
            net.tw.set_market(coin, &from, &2, &3_600, &200);
        }
        net
    }

    fn price(&self, coin: &Address, p: i128) {
        self.env.mock_all_auths();
        for f in &self.feeds {
            f.set_price(&self.owner, &OAsset::Stellar(coin.clone()), &p);
        }
    }

    /// A guard on `coins` DUSD: 3% slippage, a line at $0.97, no wait.
    fn guard(&self, coins: i128) -> u64 {
        self.env.mock_all_auths();
        MintClient::new(&self.env, &self.watch).mint(&self.owner, &(coins * UNIT));
        self.tw.create_guard(
            &self.owner,
            &NewGuard {
                watch: self.watch.clone(),
                exit: self.exit.clone(),
                path: vec![&self.env, self.watch.clone(), self.exit.clone()],
                pools: Vec::new(&self.env),
                trigger: ONE * 97 / 100,
                confirm_secs: 0,
                max_slippage_bps: 300,
                tip_bps: 10,
                cap: coins * UNIT,
                expiration_ledger: self.env.ledger().sequence() + 100_000,
            },
        )
    }

    /// A poke signed by the keeper alone, within what the network allows one transaction.
    fn poke(&self, id: u64) -> Result<PokeResult, soroban_sdk::Error> {
        self.env.mock_auths(&[MockAuth {
            address: &self.keeper,
            invoke: &MockAuthInvoke {
                contract: &self.tw.address,
                fn_name: "poke",
                args: (id, self.keeper.clone()).into_val(&self.env),
                sub_invokes: &[],
            },
        }]);
        let got = match self.tw.try_poke(&id, &self.keeper) {
            Ok(r) => Ok(r.unwrap()),
            Err(e) => Err(e.unwrap()),
        };
        let b = self.env.cost_estimate().budget();
        let (cpu, mem) = (b.cpu_instruction_cost(), b.memory_bytes_cost());
        println!("{got:?}: {:.1}M instructions, {:.1} MB", cpu as f64 / 1e6, mem as f64 / 1e6);
        assert!(cpu <= MAX_INSTRUCTIONS && mem <= MAX_MEMORY, "more than the network allows");
        got
    }

    fn balance(&self, coin: &Address, who: &Address) -> i128 {
        TokenClient::new(&self.env, coin).balance(who)
    }

    fn sold(&self, id: u64) -> (i128, i128, u32) {
        match self.tw.guard(&id).outcome {
            Outcome::Fired(f) => (f.amount_in, f.amount_out + f.tip, f.parts),
            Outcome::None => (0, 0, 0),
        }
    }

    /// Someone buys the cheap DUSD out of the pool until it holds as many of each coin again.
    fn refill(&self) {
        self.env.mock_all_auths();
        let (dusd, safe) = (self.balance(&self.watch, &self.pair), self.balance(&self.exit, &self.pair));
        let spend = (dusd - safe) / 2;
        let trader = Address::generate(&self.env);
        MintClient::new(&self.env, &self.exit).mint(&trader, &spend);
        let back = vec![&self.env, self.exit.clone(), self.watch.clone()];
        let deadline = self.env.ledger().timestamp() + 60;
        self.router.swap_exact_tokens_for_tokens(&spend, &0, &back, &trader, &deadline);
    }
}

#[test]
fn a_small_guard_leaves_in_one_swap() {
    let net = Net::new();
    let id = net.guard(1_000);
    net.price(&net.watch, ONE * 95 / 100);
    assert_eq!(net.poke(id), Ok(PokeResult::Fired));
    let (sold, got, parts) = net.sold(id);
    assert_eq!((sold, parts), (1_000 * UNIT, 1));
    assert!(got * 1_000 >= sold * 95 * 97 / 100 * 10);
    assert_eq!(net.balance(&net.watch, &net.owner), 0);
}

/// The pool holds about 100,000 of each coin. A guard on 80,000 can't leave through it at once: it
/// sells what the pool takes at its floor, waits, and sells more as traders refill the pool.
#[test]
fn a_guard_too_big_for_the_pool_leaves_in_parts() {
    let net = Net::new();
    let id = net.guard(80_000);
    let depeg = ONE * 95 / 100;
    net.price(&net.watch, depeg);

    let (mut had, mut refills) = ((0, 0, 0), 0);
    loop {
        let expected = net.tw.preview(&id);
        let got = net.poke(id);
        let now = net.sold(id);
        match got {
            Ok(PokeResult::FiredPart | PokeResult::Fired) => {
                let (part, out) = (now.0 - had.0, now.1 - had.1);
                assert_eq!((part, out), (expected.part_in, expected.part_out), "preview said otherwise");
                // no part is sold under the floor: the oracle price minus 3%
                assert!(out * 10_000 >= part * 95 / 100 * 9_700, "{part} sold for {out}");
                assert_eq!(now.2, had.2 + 1);
                had = now;
                if got == Ok(PokeResult::Fired) {
                    break;
                }
                assert_eq!(net.tw.guard(&id).state, GuardState::Armed);
                assert_eq!(net.balance(&net.watch, &net.owner), 80_000 * UNIT - now.0);
            }
            // the pool is used up for now: nothing moves until someone refills it
            Err(e) => {
                assert_eq!(e, Error::SwapShort.into());
                assert_eq!((expected.part_in, now), (0, had));
                refills += 1;
                assert!(refills < 40, "never done: sold {} of 80,000 in {} parts", now.0 / UNIT, now.2);
                net.refill();
            }
            other => panic!("{other:?}"),
        }
    }
    println!("80,000 DUSD for {} SAFE in {} parts, {refills} refills", had.1 / UNIT, had.2);
    assert_eq!(had.0, 80_000 * UNIT);
    assert!(refills > 0 && had.2 > 1);
    assert_eq!(net.balance(&net.watch, &net.owner), 0);
    assert_eq!(net.balance(&net.watch, &net.tw.address), 0);
    assert_eq!(net.balance(&net.exit, &net.tw.address), 0);
}

/// The dearest poke there is: every size is tried and none fits. It has to end in a clean refusal
/// inside the network's limits, not run out of them.
#[test]
fn a_pool_that_takes_nothing_is_refused_within_the_limits() {
    let net = Net::new();
    let id = net.guard(1_000);
    // the oracles have the coin at 0.96 and the pool has been sold down far below
    net.price(&net.watch, ONE * 96 / 100);
    let dumper = Address::generate(&net.env);
    MintClient::new(&net.env, &net.watch).mint(&dumper, &(50_000 * UNIT));
    let path = vec![&net.env, net.watch.clone(), net.exit.clone()];
    let deadline = net.env.ledger().timestamp() + 60;
    net.router.swap_exact_tokens_for_tokens(&(50_000 * UNIT), &0, &path, &dumper, &deadline);
    assert_eq!(net.poke(id), Err(Error::SwapShort.into()));
    assert_eq!(net.balance(&net.watch, &net.owner), 1_000 * UNIT);
}
