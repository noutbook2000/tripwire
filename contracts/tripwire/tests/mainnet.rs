//! Runs guards against the real Aquarius and Soroswap contracts, at the depth their pools have on
//! mainnet, on this machine.
//!
//! `pools-mainnet.txt` is a copy of mainnet entries: the Aquarius router, its two PYUSD/USDC
//! and two USDC/EURC pools, Soroswap's router, factory and USDC/EURC pair, and the coins, with their code.
//! `scripts/pools-copy.mjs` makes it again. Prices come from feeds the test sets itself.
//! The guard runs from this source; to run the built contract instead, inside the network's limits:
//!   stellar contract build --package tripwire
//!   TRIPWIRE_WASM=$PWD/target/wasm32v1-none/release/tripwire.wasm cargo test -p tripwire --test mainnet

use demo_oracle::{Asset as OAsset, DemoOracle, DemoOracleClient};
use soroban_ledger_snapshot::LedgerSnapshot;
use soroban_sdk::{
    contractclient, symbol_short,
    testutils::{Address as _, MockAuth, MockAuthInvoke},
    token::{StellarAssetClient, TokenClient},
    vec,
    xdr::{LedgerEntry, LedgerEntryData, LedgerEntryExt, LedgerKey, Limits, ReadXdr},
    Address, Bytes, Env, IntoVal, Map, Symbol, Vec,
};
use tripwire::{
    AquariusPoolClient, Asset, Error, NewGuard, Outcome, PokeResult, SourceInput, Tripwire, TripwireClient, Venue,
    ONE,
};

const UNIT: i128 = 10_000_000;
/// What one transaction may use on mainnet.
const MAX_INSTRUCTIONS: u64 = 400_000_000;
const MAX_MEMORY: u64 = 41_943_040;

/// The part of an Aquarius pool only its keepers call.
#[contractclient(name = "RolesClient")]
#[allow(dead_code)]
trait Roles {
    fn get_privileged_addrs(env: Env) -> Map<Symbol, Vec<Address>>;
    fn kill_swap(env: Env, admin: Address);
}

struct Net {
    env: Env,
    tw: TripwireClient<'static>,
    feeds: std::vec::Vec<DemoOracleClient<'static>>,
    rows: std::vec::Vec<std::vec::Vec<&'static str>>,
    owner: Address,
    keeper: Address,
}

impl Net {
    fn new() -> Net {
        let rows: std::vec::Vec<std::vec::Vec<&str>> =
            include_str!("pools-mainnet.txt").lines().map(|l| l.split(' ').collect()).collect();
        let ledger = rows.iter().find(|r| r[0] == "ledger").unwrap();
        let network = Env::default();
        let network = network.crypto().sha256(&Bytes::from_slice(&network, b"Public Global Stellar Network ; September 2015"));
        let mut copy = LedgerSnapshot {
            protocol_version: 30,
            sequence_number: ledger[1].parse().unwrap(),
            network_id: network.to_array(),
            timestamp: ledger[2].parse().unwrap(),
            base_reserve: 5_000_000,
            min_persistent_entry_ttl: 120_960,
            min_temp_entry_ttl: 17_280,
            max_entry_ttl: 3_110_400,
            ..Default::default()
        };
        for r in rows.iter().filter(|r| r[0] == "entry") {
            let key = LedgerKey::from_xdr_base64(r[1], Limits::none()).unwrap();
            let data = LedgerEntryData::from_xdr_base64(r[2], Limits::none()).unwrap();
            let entry = LedgerEntry { last_modified_ledger_seq: 0, data, ext: LedgerEntryExt::V0 };
            let until = copy.sequence_number + 3_000_000;
            copy.ledger_entries.push((Box::new(key), (Box::new(entry), Some(until))));
        }
        let env = Env::from_ledger_snapshot(copy);
        env.mock_all_auths();
        env.cost_estimate().budget().reset_unlimited();
        let at = |kind: &str| Address::from_str(&env, rows.iter().find(|r| r[0] == kind).unwrap()[1]);
        let args = (Address::generate(&env), at("soroswap"), at("aquarius"));
        let id = match std::env::var("TRIPWIRE_WASM") {
            Ok(file) => env.register(std::fs::read(file).unwrap().as_slice(), args),
            Err(_) => env.register(Tripwire, args),
        };
        let owner = Address::generate(&env);
        let feeds = (0..3)
            .map(|_| {
                let usd = OAsset::Other(symbol_short!("USD"));
                DemoOracleClient::new(&env, &env.register(DemoOracle, (owner.clone(), usd, 14u32, 300u32, false)))
            })
            .collect();
        Net { tw: TripwireClient::new(&env, &id), feeds, rows, keeper: Address::generate(&env), owner, env }
    }

    fn coin(&self, code: &str) -> Address {
        let row = self.rows.iter().find(|r| r[0] == "coin" && r[1] == code).unwrap();
        Address::from_str(&self.env, row[2])
    }

    /// The pair's pools on Aquarius, the deep one first.
    fn pools(&self, from: &str, to: &str) -> std::vec::Vec<Address> {
        let of_pair = |r: &&std::vec::Vec<&str>| r[0] == "pool" && r[1] == from && r[2] == to;
        self.rows.iter().filter(of_pair).map(|r| Address::from_str(&self.env, r[3])).collect()
    }

    fn price(&self, code: &str, p: i128) {
        self.env.mock_all_auths();
        let coin = self.coin(code);
        let mut from = Vec::new(&self.env);
        for f in &self.feeds {
            f.set_price(&self.owner, &OAsset::Stellar(coin.clone()), &p);
            from.push_back(SourceInput { oracle: f.address.clone(), asset: Asset::Stellar(coin.clone()) });
        }
        self.tw.set_market(&coin, &from, &2, &3_600, &200);
    }

    /// What the pool pays now for one coin, as a price in the other: the market has already moved
    /// to where the feeds are, so only the pool's own depth decides how much a guard can sell.
    fn rate(&self, from: &str, to: &str) -> i128 {
        let one = AquariusPoolClient::new(&self.env, &self.pools(from, to)[0]);
        let place = if self.coin(from) < self.coin(to) { 0 } else { 1 };
        one.estimate_swap(&place, &(1 - place), &(UNIT as u128)) as i128 * (ONE / UNIT)
    }

    /// A guard with a 1% limit and no wait that fires at the prices set now. It may use this many
    /// of the pair's Aquarius pools besides Soroswap.
    fn guard(&self, from: &str, to: &str, coins: i128, on_aquarius: usize) -> u64 {
        self.guard_in(from, to, coins, &self.pools(from, to)[..on_aquarius])
    }

    /// The same, with these pools.
    fn guard_in(&self, from: &str, to: &str, coins: i128, on_aquarius: &[Address]) -> u64 {
        self.env.mock_all_auths();
        let (watch, exit) = (self.coin(from), self.coin(to));
        if coins > 0 {
            StellarAssetClient::new(&self.env, &watch).mint(&self.owner, &(coins * UNIT));
        }
        let mut pools = Vec::new(&self.env);
        on_aquarius.iter().for_each(|p| pools.push_back(p.clone()));
        self.tw.create_guard(
            &self.owner,
            &NewGuard {
                path: vec![&self.env, watch.clone(), exit.clone()],
                pools,
                trigger: self.tw.health(&watch).price + 1,
                watch,
                exit,
                confirm_secs: 0,
                max_slippage_bps: 100,
                tip_bps: 10,
                cap: self.balance(from, &self.owner),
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

    /// Coins sold and received so far, tips included.
    fn sold(&self, id: u64) -> (i128, i128) {
        match self.tw.guard(&id).outcome {
            Outcome::Fired(f) => (f.amount_in, f.amount_out + f.tip),
            Outcome::None => (0, 0),
        }
    }

    fn balance(&self, code: &str, who: &Address) -> i128 {
        TokenClient::new(&self.env, &self.coin(code)).balance(who)
    }
}

/// A million PYUSD leaves in one swap. Without Aquarius not one coin would: Soroswap has no such pool.
#[test]
fn a_million_pyusd_leaves_in_one_swap() {
    let net = Net::new();
    net.price("USDC", ONE);
    net.price("PYUSD", net.rate("PYUSD", "USDC"));
    let soroswap_only = net.guard("PYUSD", "USDC", 1_000_000, 0);
    assert_eq!(net.poke(soroswap_only), Err(Error::SwapShort.into()));
    net.env.mock_all_auths();
    net.tw.cancel_guard(&soroswap_only);

    let id = net.guard("PYUSD", "USDC", 0, 1);
    let deep = net.pools("PYUSD", "USDC").remove(0);
    let had = net.balance("PYUSD", &deep);
    let pv = net.tw.preview(&id);
    assert_eq!((pv.part_in, &pv.part_at), (1_000_000 * UNIT, &Venue::Aquarius(deep.clone())));
    assert_eq!(net.poke(id), Ok(PokeResult::Fired));
    let (sold, got) = net.sold(id);
    assert_eq!((sold, got), (pv.part_in, pv.part_out), "preview said otherwise");
    println!("1,000,000 PYUSD for {} USDC", got / UNIT);
    assert!(got >= pv.min_out);
    assert_eq!(net.balance("PYUSD", &deep), had + sold);
    assert_eq!(net.balance("PYUSD", &net.owner), 0);
    assert_eq!(net.balance("USDC", &net.owner) + net.balance("USDC", &net.keeper), got);
    for coin in ["PYUSD", "USDC"] {
        assert_eq!(net.balance(coin, &net.tw.address), 0);
    }
}

/// Both venues have USDC/EURC, and the guard finds the deeper one by itself.
#[test]
fn a_guard_sells_far_more_with_aquarius_than_without() {
    let net = Net::new();
    net.price("USDC", ONE);
    net.price("EURC", ONE * ONE / net.rate("USDC", "EURC"));
    let mut sold = [0, 0];
    for (on_aquarius, sold) in sold.iter_mut().enumerate() {
        let id = net.guard("USDC", "EURC", if on_aquarius == 0 { 20_000 } else { 0 }, on_aquarius);
        let pv = net.tw.preview(&id);
        if pv.part_in > 0 {
            assert_eq!(net.poke(id), Ok(PokeResult::FiredPart));
            assert_eq!(net.sold(id), (pv.part_in, pv.part_out));
        }
        *sold = pv.part_in;
        net.env.mock_all_auths();
        net.tw.cancel_guard(&id);
    }
    println!("first swap of 20,000 USDC: {} on Soroswap alone, {} with Aquarius", sold[0] / UNIT, sold[1] / UNIT);
    assert!(sold[1] >= 1_000 * UNIT && sold[1] > sold[0] * 10);
}

/// The pair's other pool has price ranges and holds about 185,000 USDC. Asked to sell more PYUSD than
/// that, it sells what it can and gives the rest back to the caller. A guard offers it only what it
/// takes, so nothing is left in the contract and the rest stays guarded.
#[test]
fn a_real_pool_that_runs_dry_leaves_nothing_behind() {
    let net = Net::new();
    // the pool still pays about 1.00 while the feeds are at 0.93
    net.price("USDC", ONE);
    net.price("PYUSD", ONE * 93 / 100);
    let ranges = net.pools("PYUSD", "USDC").remove(1);
    let holds = net.balance("USDC", &ranges) / UNIT;
    let coins = holds * 104 / 100;
    let id = net.guard_in("PYUSD", "USDC", coins, &[ranges.clone()]);
    let pv = net.tw.preview(&id);
    assert_eq!(pv.part_at, Venue::Aquarius(ranges.clone()));
    assert!(pv.part_in < pv.amount_in && pv.part_in > pv.amount_in * 95 / 100);

    let had = net.balance("PYUSD", &ranges);
    assert_eq!(net.poke(id), Ok(PokeResult::FiredPart));
    let (sold, got) = net.sold(id);
    println!("{coins} PYUSD offered to a pool with {holds} USDC: sold {} for {}", sold / UNIT, got / UNIT);
    assert_eq!(net.balance("PYUSD", &ranges), had + sold);
    assert_eq!(net.balance("PYUSD", &net.tw.address), 0);
    assert_eq!(net.balance("PYUSD", &net.owner), coins * UNIT - sold);
    let rest = net.tw.preview(&id).amount_in;
    assert_eq!(rest, coins * UNIT - sold, "the rest is no longer guarded");
}

/// Aquarius can pause a pool. The real one goes on quoting while paused and refuses the swap, so a
/// guard has to ask, and leave through another pool.
#[test]
fn a_pool_aquarius_paused_is_passed_over() {
    let net = Net::new();
    net.price("USDC", ONE);
    net.price("PYUSD", net.rate("PYUSD", "USDC"));
    let [deep, other] = &net.pools("PYUSD", "USDC")[..] else { panic!("two pools") };
    let id = net.guard("PYUSD", "USDC", 1_000, 2);
    let place = if net.coin("PYUSD") < net.coin("USDC") { 0 } else { 1 };
    let quote = || AquariusPoolClient::new(&net.env, deep).estimate_swap(&place, &(1 - place), &(UNIT as u128));
    let open = quote();
    assert_eq!(net.tw.preview(&id).part_at, Venue::Aquarius(deep.clone()));

    net.env.mock_all_auths();
    let roles = RolesClient::new(&net.env, deep);
    let pauser = roles.get_privileged_addrs().get(Symbol::new(&net.env, "PauseAdmin")).unwrap().get(0).unwrap();
    roles.kill_swap(&pauser);
    assert_eq!(quote(), open, "a paused pool still quotes");
    let pv = net.tw.preview(&id);
    println!("with the deep pool paused: {} of 1,000 at {:?}", pv.part_in / UNIT, pv.part_at);
    assert_ne!(pv.part_at, Venue::Aquarius(deep.clone()));
    if pv.part_in > 0 {
        assert_eq!(pv.part_at, Venue::Aquarius(other.clone()));
        assert!(net.poke(id).is_ok());
        assert_eq!(net.sold(id), (pv.part_in, pv.part_out));
    }
}

/// The dearest pokes there are: two pools and Soroswap, asked at size after size, and none fits. They
/// have to end in a clean refusal inside the network's limits, not run out of them, and a guard far
/// bigger than the pools must cost no more than one of their size.
#[test]
fn pools_that_take_nothing_are_refused_within_the_limits() {
    for coins in [10_000, 20_000, 1_000_000, 100_000_000] {
        let net = Net::new();
        // the feeds have USDC 5% above what any pool pays for it
        net.price("USDC", ONE * 105 / 100);
        net.price("EURC", ONE * ONE / net.rate("USDC", "EURC"));
        let id = net.guard("USDC", "EURC", coins, 2);
        assert_eq!(net.tw.preview(&id).part_at, Venue::None);
        assert_eq!(net.poke(id), Err(Error::SwapShort.into()));
        assert_eq!(net.balance("USDC", &net.owner), coins * UNIT);
        // a quarter of what one transaction may use
        assert!(net.env.cost_estimate().budget().cpu_instruction_cost() < 100_000_000);
    }
}

/// A guard on far more than the pools hold still sells what they take, again within the limits.
#[test]
fn a_guard_bigger_than_the_market_still_sells() {
    let net = Net::new();
    net.price("USDC", ONE * 110 / 100);
    net.price("PYUSD", net.rate("PYUSD", "USDC") * 110 / 100);
    let id = net.guard("PYUSD", "USDC", 100_000_000, 2);
    assert_eq!(net.poke(id), Ok(PokeResult::FiredPart));
    let (sold, got) = net.sold(id);
    println!("100,000,000 PYUSD: the first swap sold {} for {} USDC", sold / UNIT, got / UNIT);
    assert!(sold >= 1_000_000 * UNIT);
}
