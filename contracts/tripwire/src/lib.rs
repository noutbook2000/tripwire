//! Tripwire: a non-custodial depeg guard for stablecoin holders on Stellar.
//!
//! A holder keeps their stablecoins in their own wallet and gives Tripwire a capped,
//! expiring allowance on one coin. If that coin's price, taken as the median of several
//! independent SEP-40 oracles, stays below the holder's trigger for the holder's
//! confirmation window, anyone can call `poke` and Tripwire pulls the coin, swaps it on
//! Soroswap or Aquarius, whichever pays more, for the holder's exit coin with a slippage
//! bound priced from the same oracles, and pays the result back to the holder (minus an
//! optional keeper tip).
//!
//! Safety properties:
//! * Funds never sit in Tripwire: they move only inside the firing transaction.
//! * A guard copies its oracle sets when it is created, so later admin changes to the
//!   market list cannot change an existing guard.
//! * One broken, stale or lying oracle cannot fire a guard: readings are filtered for
//!   freshness and outliers, and a quorum of agreeing feeds is required. Nor can it stop
//!   one: a reading no market could give (above `MAX_PRICE`) is an outlier from the start.
//! * Tripwire will not swap into an exit coin that is itself below the trigger.
//! * The swap must return at least the oracle-implied fair value minus the holder's
//!   slippage limit, or the whole transaction reverts and the guard stays armed.
//! * Pools too shallow for the whole amount do not block the exit: the guard sells the part
//!   one pool takes at that floor, stays armed, and goes to whichever pool pays most next.
#![no_std]

use soroban_sdk::{
    auth::{ContractContext, InvokerContractAuthEntry, SubContractInvocation},
    contract, contractclient, contracterror, contractevent, contractimpl, contracttype,
    panic_with_error, token, vec, Address, BytesN, Env, IntoVal, Map, Symbol, Vec,
};

// ───────────────────────────── external interfaces ─────────────────────────────

/// SEP-40 asset identifier (Reflector, RedStone and others use this exact shape).
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub enum Asset {
    Stellar(Address),
    Other(Symbol),
}

/// SEP-40 price record.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct PriceData {
    pub price: i128,
    pub timestamp: u64,
}

/// The part of SEP-40 that Tripwire reads.
#[contractclient(name = "Sep40Client")]
pub trait Sep40 {
    fn decimals(env: Env) -> u32;
    fn lastprice(env: Env, asset: Asset) -> Option<PriceData>;
}

/// The part of the Soroswap router that Tripwire calls.
#[contractclient(name = "RouterClient")]
pub trait Router {
    fn router_pair_for(env: Env, token_a: Address, token_b: Address) -> Address;
    fn router_get_amounts_out(env: Env, amount_in: i128, path: Vec<Address>) -> Vec<i128>;
    fn swap_exact_tokens_for_tokens(
        env: Env,
        amount_in: i128,
        amount_out_min: i128,
        path: Vec<Address>,
        to: Address,
        deadline: u64,
    ) -> Vec<i128>;
}

/// The part of the Aquarius router that Tripwire calls: the pools it has made for a set of coins.
#[contractclient(name = "AquariusClient")]
pub trait Aquarius {
    fn get_pools(env: Env, tokens: Vec<Address>) -> Map<BytesN<32>, Address>;
}

/// The part of an Aquarius pool that Tripwire calls. A coin is named by its place among the
/// pool's coins, which are in address order.
#[contractclient(name = "AquariusPoolClient")]
pub trait AquariusPool {
    fn get_is_killed_swap(env: Env) -> bool;
    fn estimate_swap(env: Env, in_idx: u32, out_idx: u32, in_amount: u128) -> u128;
    fn estimate_swap_strict_receive(env: Env, in_idx: u32, out_idx: u32, out_amount: u128) -> u128;
    fn swap(env: Env, user: Address, in_idx: u32, out_idx: u32, in_amount: u128, out_min: u128) -> u128;
}

// ───────────────────────────────────── types ─────────────────────────────────────

/// Internal price scale: 14 decimals, 1.00 USD = 10^14 (same as Reflector).
pub const PRICE_DECIMALS: u32 = 14;
pub const ONE: i128 = 100_000_000_000_000;
/// The highest reading the price rule will consider: a trillion dollars a unit. Above it no
/// market price is possible, so the reading is an outlier whatever the rule's settings, and
/// every sum and product in the rule stays far below the i128 limit (about 1.7e38).
pub const MAX_PRICE: i128 = 1_000_000_000_000 * ONE;

pub const MAX_SOURCES: u32 = 5;
pub const MAX_TIP_BPS: u32 = 100;
pub const MAX_SLIPPAGE_BPS: u32 = 1_000;
pub const MAX_CONFIRM_SECS: u64 = 7 * 24 * 3_600;
pub const MAX_PATH: u32 = 4;
/// Most Aquarius pools one guard may name. Every pool is asked its price at every size.
pub const MAX_POOLS: u32 = 2;
pub const MAX_GUARDS_PER_OWNER: u32 = 20;
/// A firing guard tries the whole amount, then a half, a quarter and so on, this many times:
/// the smallest part it sells is 1/1024 of what it holds.
pub const MAX_HALVINGS: u32 = 10;
/// A timestamp above this is taken to be in milliseconds.
const MS_THRESHOLD: u64 = 100_000_000_000;
/// Allowed clock skew for oracle timestamps slightly in the future.
const FUTURE_SKEW: u64 = 60;
const SWAP_DEADLINE: u64 = 300;
const DAY: u32 = 17_280;

/// One oracle feed for one coin.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Source {
    pub oracle: Address,
    pub asset: Asset,
    /// Read from the oracle when the market is set.
    pub decimals: u32,
}

/// How a coin's price is decided.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Feed {
    pub sources: Vec<Source>,
    /// Minimum number of fresh, agreeing sources.
    pub quorum: u32,
    /// A reading older than this many seconds is ignored.
    pub max_age: u64,
    /// A reading further than this from the median is ignored (basis points, 0 = keep all).
    pub max_dev_bps: u32,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct SourceInput {
    pub oracle: Address,
    pub asset: Asset,
}

#[contracttype]
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum ReadingStatus {
    Used,
    Stale,
    Missing,
    Outlier,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Reading {
    pub oracle: Address,
    /// Scaled to 14 decimals; 0 when missing.
    pub price: i128,
    /// Seconds.
    pub timestamp: u64,
    pub status: ReadingStatus,
}

/// The verdict on one coin's price right now.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Health {
    /// Median of the used readings, 14 decimals; 0 when no quorum.
    pub price: i128,
    pub used: u32,
    pub quorum: u32,
    /// True when at least `quorum` fresh readings agree.
    pub ok: bool,
    pub readings: Vec<Reading>,
    pub at: u64,
}

#[contracttype]
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum GuardState {
    Watching,
    Armed,
    Fired,
    Cancelled,
}

/// What a guard has sold: totals over all its swaps, and the time, price and keeper of the last.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct FireRecord {
    pub at: u64,
    pub price: i128,
    pub amount_in: i128,
    /// Paid to the owner, after tips.
    pub amount_out: i128,
    pub tip: i128,
    pub keeper: Address,
    /// How many swaps it took.
    pub parts: u32,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct NewGuard {
    /// The coin to protect.
    pub watch: Address,
    /// The coin to flee into.
    pub exit: Address,
    /// Swap route on Soroswap: watch first, exit last.
    pub path: Vec<Address>,
    /// Aquarius pools of the two coins to try as well (may be empty).
    pub pools: Vec<Address>,
    /// Fire when the median price is below this (14 decimals).
    pub trigger: i128,
    /// The price must still be below the trigger this many seconds after arming.
    pub confirm_secs: u64,
    /// Worst accepted result below oracle fair value, basis points.
    pub max_slippage_bps: u32,
    /// Reward for whoever fires the guard, basis points of the output.
    pub tip_bps: u32,
    /// Most of the watched coin Tripwire may move (also the allowance amount).
    pub cap: i128,
    /// Ledger at which the allowance, and so the guard, lapses.
    pub expiration_ledger: u32,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Guard {
    pub id: u64,
    pub owner: Address,
    pub watch: Address,
    pub exit: Address,
    pub path: Vec<Address>,
    pub pools: Vec<Address>,
    pub trigger: i128,
    pub confirm_secs: u64,
    pub max_slippage_bps: u32,
    pub tip_bps: u32,
    pub cap: i128,
    pub expiration_ledger: u32,
    /// Oracle sets copied from the market list at creation.
    pub watch_feed: Feed,
    pub exit_feed: Feed,
    pub state: GuardState,
    pub created_at: u64,
    /// When it was armed (0 when not armed).
    pub armed_at: u64,
    pub outcome: Outcome,
}

/// What a guard has sold so far. A guard that sold a part is still live until its state says
/// `Fired`; one cancelled or expired halfway keeps the record of what it sold.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub enum Outcome {
    None,
    Fired(FireRecord),
}

/// Where a guard sells.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub enum Venue {
    /// Nowhere for now: no pool pays enough (only a preview says this).
    None,
    /// Along the guard's path.
    Soroswap,
    /// In one of the guard's pools.
    Aquarius(Address),
}

/// What a `poke` did.
#[contracttype]
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum PokeResult {
    /// Price is above the trigger; nothing to do.
    Healthy,
    /// Not enough fresh, agreeing oracles to decide anything.
    Unsure,
    /// Price fell below the trigger; the confirmation clock started.
    Armed,
    /// Armed and still below, but the confirmation window is not over.
    Waiting,
    /// Price recovered; the clock was reset.
    Disarmed,
    /// The swap ran and the guard is done.
    Fired,
    /// No pool took more than a part at a fair price. The guard stays armed for the rest.
    FiredPart,
}

/// What firing now would do, for the UI.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Preview {
    pub watch: Health,
    pub exit: Health,
    /// How much of the watched coin the guard may still move.
    pub amount_in: i128,
    /// Oracle-implied value of that amount in the exit coin.
    pub fair_out: i128,
    /// Least a swap of all of it may return.
    pub min_out: i128,
    /// The most one pool would return for all of it now (0 if none gave a quote).
    pub quote_out: i128,
    /// The part one firing poke would swap now: all of it, less, or 0 if every pool pays too little.
    pub part_in: i128,
    /// What the pool would return for that part.
    pub part_out: i128,
    /// Where that part would go.
    pub part_at: Venue,
    /// Seconds left until a firing poke is possible (0 if it is possible now).
    pub fires_in: u64,
}

#[contracterror]
#[derive(Copy, Clone, Debug, Eq, PartialEq, PartialOrd, Ord)]
#[repr(u32)]
pub enum Error {
    UnknownMarket = 1,
    BadSources = 2,
    BadQuorum = 3,
    BadTrigger = 4,
    BadPath = 5,
    BadLimits = 6,
    BadCap = 7,
    BadExpiration = 8,
    GuardExists = 9,
    GuardNotFound = 10,
    NotLive = 11,
    TooManyGuards = 12,
    NothingToMove = 13,
    ExitUnhealthy = 14,
    SwapShort = 15,
    BadPool = 16,
}

#[contracttype]
#[derive(Clone)]
enum Key {
    Admin,
    Router,
    Aquarius,
    NextId,
    Markets,
    Market(Address),
    Guard(u64),
    Live(Address, Address),
    Owner(Address),
}

// ───────────────────────────────────── events ─────────────────────────────────────

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct MarketSet {
    #[topic]
    pub token: Address,
    pub sources: u32,
    pub quorum: u32,
}

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct MarketRemoved {
    #[topic]
    pub token: Address,
}

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct GuardCreated {
    #[topic]
    pub id: u64,
    #[topic]
    pub owner: Address,
    pub watch: Address,
    pub exit: Address,
    pub trigger: i128,
    pub cap: i128,
}

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct GuardArmed {
    #[topic]
    pub id: u64,
    pub price: i128,
}

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct GuardDisarmed {
    #[topic]
    pub id: u64,
    pub price: i128,
}

/// One swap of a guard.
#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct GuardFired {
    #[topic]
    pub id: u64,
    #[topic]
    pub owner: Address,
    pub price: i128,
    pub amount_in: i128,
    pub amount_out: i128,
    pub tip: i128,
    pub keeper: Address,
    /// Still to be sold; 0 when the guard is done.
    pub left: i128,
    pub at: Venue,
}

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct GuardCancelled {
    #[topic]
    pub id: u64,
}

// ─────────────────────────────────── contract ───────────────────────────────────

#[contract]
pub struct Tripwire;

#[contractimpl]
impl Tripwire {
    /// `router` (Soroswap's) and `aquarius` (the Aquarius router) are fixed for the life of the
    /// contract, so no one can later redirect swaps.
    pub fn __constructor(env: Env, admin: Address, router: Address, aquarius: Address) {
        let s = env.storage().instance();
        s.set(&Key::Admin, &admin);
        s.set(&Key::Router, &router);
        s.set(&Key::Aquarius, &aquarius);
        s.set(&Key::NextId, &1u64);
        s.set(&Key::Markets, &Vec::<Address>::new(&env));
    }

    // ---------- admin: the list of coins a new guard can use ----------

    pub fn set_market(
        env: Env,
        token: Address,
        sources: Vec<SourceInput>,
        quorum: u32,
        max_age: u64,
        max_dev_bps: u32,
    ) {
        admin(&env).require_auth();
        let n = sources.len();
        if n == 0 || n > MAX_SOURCES {
            panic_with_error!(&env, Error::BadSources);
        }
        if quorum == 0 || quorum > n {
            panic_with_error!(&env, Error::BadQuorum);
        }
        if max_age == 0 || max_dev_bps > 5_000 {
            panic_with_error!(&env, Error::BadLimits);
        }
        let mut out: Vec<Source> = Vec::new(&env);
        for (i, s) in sources.iter().enumerate() {
            for t in sources.iter().skip(i + 1) {
                if t.oracle == s.oracle && t.asset == s.asset {
                    panic_with_error!(&env, Error::BadSources);
                }
            }
            let decimals = Sep40Client::new(&env, &s.oracle).decimals();
            if decimals > 18 {
                panic_with_error!(&env, Error::BadSources);
            }
            out.push_back(Source { oracle: s.oracle, asset: s.asset, decimals });
        }
        let feed = Feed { sources: out, quorum, max_age, max_dev_bps };
        let key = Key::Market(token.clone());
        let p = env.storage().persistent();
        if !p.has(&key) {
            let mut list: Vec<Address> = env.storage().instance().get(&Key::Markets).unwrap();
            list.push_back(token.clone());
            env.storage().instance().set(&Key::Markets, &list);
        }
        p.set(&key, &feed);
        bump(&env, &key);
        bump_instance(&env);
        MarketSet { token, sources: n, quorum }.publish(&env);
    }

    pub fn remove_market(env: Env, token: Address) {
        admin(&env).require_auth();
        let key = Key::Market(token.clone());
        if !env.storage().persistent().has(&key) {
            panic_with_error!(&env, Error::UnknownMarket);
        }
        env.storage().persistent().remove(&key);
        let list: Vec<Address> = env.storage().instance().get(&Key::Markets).unwrap();
        let mut kept = Vec::new(&env);
        for t in list.iter() {
            if t != token {
                kept.push_back(t);
            }
        }
        env.storage().instance().set(&Key::Markets, &kept);
        MarketRemoved { token }.publish(&env);
    }

    pub fn set_admin(env: Env, new_admin: Address) {
        admin(&env).require_auth();
        new_admin.require_auth();
        env.storage().instance().set(&Key::Admin, &new_admin);
    }

    // ---------- holders ----------

    /// Creates a guard and, in the same call, sets the capped, expiring allowance it needs.
    pub fn create_guard(env: Env, owner: Address, p: NewGuard) -> u64 {
        owner.require_auth();
        let watch_feed = market(&env, &p.watch);
        let exit_feed = market(&env, &p.exit);

        if p.trigger <= 0 || p.trigger >= 10 * ONE {
            panic_with_error!(&env, Error::BadTrigger);
        }
        let n = p.path.len();
        if p.watch == p.exit
            || n < 2
            || n > MAX_PATH
            || p.path.get(0).unwrap() != p.watch
            || p.path.get(n - 1).unwrap() != p.exit
        {
            panic_with_error!(&env, Error::BadPath);
        }
        check_pools(&env, &p);
        if p.confirm_secs > MAX_CONFIRM_SECS
            || p.max_slippage_bps > MAX_SLIPPAGE_BPS
            || p.tip_bps > MAX_TIP_BPS
        {
            panic_with_error!(&env, Error::BadLimits);
        }
        if p.cap <= 0 {
            panic_with_error!(&env, Error::BadCap);
        }
        if p.expiration_ledger <= env.ledger().sequence() {
            panic_with_error!(&env, Error::BadExpiration);
        }
        let live_key = Key::Live(owner.clone(), p.watch.clone());
        if let Some(id) = env.storage().persistent().get::<_, u64>(&live_key) {
            let g = load(&env, id);
            if is_live(&env, &g) {
                panic_with_error!(&env, Error::GuardExists);
            }
        }
        let owner_key = Key::Owner(owner.clone());
        let mut mine: Vec<u64> = env
            .storage()
            .persistent()
            .get(&owner_key)
            .unwrap_or(Vec::new(&env));
        // forget finished guards so the list stays short
        let mut kept = Vec::new(&env);
        for id in mine.iter() {
            if let Some(g) = env.storage().persistent().get::<_, Guard>(&Key::Guard(id)) {
                if is_live(&env, &g) || kept.len() < MAX_GUARDS_PER_OWNER / 2 {
                    kept.push_back(id);
                }
            }
        }
        mine = kept;
        if mine.len() >= MAX_GUARDS_PER_OWNER {
            panic_with_error!(&env, Error::TooManyGuards);
        }

        let me = env.current_contract_address();
        token::Client::new(&env, &p.watch).approve(&owner, &me, &p.cap, &p.expiration_ledger);

        let id: u64 = env.storage().instance().get(&Key::NextId).unwrap();
        env.storage().instance().set(&Key::NextId, &(id + 1));
        let g = Guard {
            id,
            owner: owner.clone(),
            watch: p.watch.clone(),
            exit: p.exit.clone(),
            path: p.path,
            pools: p.pools,
            trigger: p.trigger,
            confirm_secs: p.confirm_secs,
            max_slippage_bps: p.max_slippage_bps,
            tip_bps: p.tip_bps,
            cap: p.cap,
            expiration_ledger: p.expiration_ledger,
            watch_feed,
            exit_feed,
            state: GuardState::Watching,
            created_at: env.ledger().timestamp(),
            armed_at: 0,
            outcome: Outcome::None,
        };
        save(&env, &g);
        env.storage().persistent().set(&live_key, &id);
        bump(&env, &live_key);
        mine.push_back(id);
        env.storage().persistent().set(&owner_key, &mine);
        bump(&env, &owner_key);
        bump_instance(&env);
        GuardCreated {
            id,
            owner,
            watch: g.watch,
            exit: g.exit,
            trigger: g.trigger,
            cap: g.cap,
        }
        .publish(&env);
        id
    }

    /// Stops a guard and sets its allowance back to zero.
    pub fn cancel_guard(env: Env, id: u64) {
        let mut g = load(&env, id);
        g.owner.require_auth();
        if g.state != GuardState::Watching && g.state != GuardState::Armed {
            panic_with_error!(&env, Error::NotLive);
        }
        g.state = GuardState::Cancelled;
        g.armed_at = 0;
        save(&env, &g);
        env.storage()
            .persistent()
            .remove(&Key::Live(g.owner.clone(), g.watch.clone()));
        let me = env.current_contract_address();
        // Revoke with arguments fixed when the guard was made: the owner signs this nested call
        // while the wallet prepares the transaction, and the network runs it a few ledgers later.
        // An argument taken from the current ledger would no longer match what was signed.
        token::Client::new(&env, &g.watch).approve(&g.owner, &me, &0, &g.expiration_ledger);
        GuardCancelled { id }.publish(&env);
    }

    // ---------- anyone ----------

    /// Moves a guard along: arm, wait, disarm or fire. Anyone may call it; `keeper`
    /// receives the tip if it fires.
    pub fn poke(env: Env, id: u64, keeper: Address) -> PokeResult {
        keeper.require_auth();
        let mut g = load(&env, id);
        if !is_live(&env, &g) {
            panic_with_error!(&env, Error::NotLive);
        }
        let now = env.ledger().timestamp();
        let h = health_of(&env, &g.watch_feed);
        if !h.ok {
            return PokeResult::Unsure;
        }
        if h.price >= g.trigger {
            if g.state == GuardState::Armed {
                g.state = GuardState::Watching;
                g.armed_at = 0;
                save(&env, &g);
                GuardDisarmed { id, price: h.price }.publish(&env);
                return PokeResult::Disarmed;
            }
            return PokeResult::Healthy;
        }
        if g.state == GuardState::Watching {
            g.state = GuardState::Armed;
            g.armed_at = now;
            save(&env, &g);
            GuardArmed { id, price: h.price }.publish(&env);
            if g.confirm_secs > 0 {
                return PokeResult::Armed;
            }
        } else if now < g.armed_at + g.confirm_secs {
            return PokeResult::Waiting;
        }
        fire(&env, &mut g, &h, &keeper)
    }

    // ---------- reads ----------

    pub fn health(env: Env, token: Address) -> Health {
        health_of(&env, &market(&env, &token))
    }

    pub fn guard_health(env: Env, id: u64) -> Health {
        health_of(&env, &load(&env, id).watch_feed)
    }

    pub fn preview(env: Env, id: u64) -> Preview {
        let g = load(&env, id);
        let hw = health_of(&env, &g.watch_feed);
        let he = health_of(&env, &g.exit_feed);
        let me = env.current_contract_address();
        let watch = token::Client::new(&env, &g.watch);
        let amount_in = movable(&env, &g, &watch, &me);
        let (fair_out, min_out) = if hw.ok && he.ok && amount_in > 0 {
            (
                fair_value(&env, &g, amount_in, hw.price, he.price),
                floor_of(&env, &g, amount_in, hw.price, he.price),
            )
        } else {
            (0, 0)
        };
        let venues = venues(&env, &g);
        let quote_out = if amount_in > 0 { best(&env, &g, &venues, amount_in, 1).map_or(0, |b| b.1) } else { 0 };
        let part =
            if fair_out > 0 { part_now(&env, &g, &venues, amount_in, hw.price, he.price) } else { None };
        let (part_in, part_out, part_at) =
            part.map_or((0, 0, Venue::None), |p| (p.amount, p.quote, p.at));
        let now = env.ledger().timestamp();
        let fires_in = if g.state == GuardState::Armed && now < g.armed_at + g.confirm_secs {
            g.armed_at + g.confirm_secs - now
        } else if g.state == GuardState::Watching && hw.ok && hw.price < g.trigger {
            g.confirm_secs
        } else {
            0
        };
        Preview { watch: hw, exit: he, amount_in, fair_out, min_out, quote_out, part_in, part_out, part_at, fires_in }
    }

    pub fn guard(env: Env, id: u64) -> Guard {
        load(&env, id)
    }

    pub fn guards_of(env: Env, owner: Address) -> Vec<Guard> {
        let ids: Vec<u64> = env
            .storage()
            .persistent()
            .get(&Key::Owner(owner))
            .unwrap_or(Vec::new(&env));
        let mut out = Vec::new(&env);
        for id in ids.iter() {
            if let Some(g) = env.storage().persistent().get::<_, Guard>(&Key::Guard(id)) {
                out.push_back(g);
            }
        }
        out
    }

    /// Guards with ids in `[start, start + limit)`, for keepers and the activity page.
    pub fn guards(env: Env, start: u64, limit: u32) -> Vec<Guard> {
        let next: u64 = env.storage().instance().get(&Key::NextId).unwrap();
        let mut out = Vec::new(&env);
        let mut id = if start == 0 { 1 } else { start };
        let lim = if limit > 50 { 50 } else { limit };
        while id < next && out.len() < lim {
            if let Some(g) = env.storage().persistent().get::<_, Guard>(&Key::Guard(id)) {
                out.push_back(g);
            }
            id += 1;
        }
        out
    }

    pub fn guard_count(env: Env) -> u64 {
        let next: u64 = env.storage().instance().get(&Key::NextId).unwrap();
        next - 1
    }

    pub fn market(env: Env, token: Address) -> Feed {
        market(&env, &token)
    }

    pub fn markets(env: Env) -> Vec<Address> {
        env.storage().instance().get(&Key::Markets).unwrap()
    }

    pub fn admin(env: Env) -> Address {
        admin(&env)
    }

    pub fn router(env: Env) -> Address {
        router(&env)
    }

    pub fn aquarius(env: Env) -> Address {
        aquarius(&env)
    }
}

// ───────────────────────────────── internals ─────────────────────────────────

fn admin(env: &Env) -> Address {
    env.storage().instance().get(&Key::Admin).unwrap()
}

fn router(env: &Env) -> Address {
    env.storage().instance().get(&Key::Router).unwrap()
}

fn aquarius(env: &Env) -> Address {
    env.storage().instance().get(&Key::Aquarius).unwrap()
}

fn market(env: &Env, token: &Address) -> Feed {
    let key = Key::Market(token.clone());
    match env.storage().persistent().get::<_, Feed>(&key) {
        Some(f) => f,
        None => panic_with_error!(env, Error::UnknownMarket),
    }
}

fn load(env: &Env, id: u64) -> Guard {
    let key = Key::Guard(id);
    match env.storage().persistent().get::<_, Guard>(&key) {
        Some(g) => {
            bump(env, &key);
            g
        }
        None => panic_with_error!(env, Error::GuardNotFound),
    }
}

fn save(env: &Env, g: &Guard) {
    let key = Key::Guard(g.id);
    env.storage().persistent().set(&key, g);
    bump(env, &key);
}

fn bump(env: &Env, key: &Key) {
    env.storage().persistent().extend_ttl(key, 15 * DAY, 30 * DAY);
}

fn bump_instance(env: &Env) {
    env.storage().instance().extend_ttl(15 * DAY, 30 * DAY);
}

fn is_live(env: &Env, g: &Guard) -> bool {
    (g.state == GuardState::Watching || g.state == GuardState::Armed)
        && g.expiration_ledger > env.ledger().sequence()
}

/// Scale an oracle price to 14 decimals.
fn scale(price: i128, decimals: u32) -> i128 {
    if decimals == PRICE_DECIMALS {
        price
    } else if decimals < PRICE_DECIMALS {
        price.checked_mul(10i128.pow(PRICE_DECIMALS - decimals)).unwrap_or(0)
    } else {
        price / 10i128.pow(decimals - PRICE_DECIMALS)
    }
}

fn median(sorted: &[i128]) -> i128 {
    let n = sorted.len();
    if n == 0 {
        0
    } else if n % 2 == 1 {
        sorted[n / 2]
    } else {
        (sorted[n / 2 - 1] + sorted[n / 2]) / 2
    }
}

fn sort(a: &mut [i128]) {
    for i in 1..a.len() {
        let mut j = i;
        while j > 0 && a[j - 1] > a[j] {
            a.swap(j - 1, j);
            j -= 1;
        }
    }
}

/// Reads every source; drops missing, stale and outlying ones; takes the median.
pub(crate) fn health_of(env: &Env, feed: &Feed) -> Health {
    let now = env.ledger().timestamp();
    let mut readings: Vec<Reading> = Vec::new(env);
    let mut fresh = [0i128; MAX_SOURCES as usize];
    let mut nf = 0usize;

    for s in feed.sources.iter() {
        let got = match Sep40Client::new(env, &s.oracle).try_lastprice(&s.asset) {
            Ok(Ok(Some(pd))) => Some(pd),
            _ => None,
        };
        let r = match got {
            Some(pd) if pd.price > 0 => {
                let ts = if pd.timestamp > MS_THRESHOLD { pd.timestamp / 1_000 } else { pd.timestamp };
                let price = scale(pd.price, s.decimals);
                let age_ok = if ts <= now { now - ts <= feed.max_age } else { ts - now <= FUTURE_SKEW };
                let status = if price <= 0 {
                    ReadingStatus::Missing
                } else if price > MAX_PRICE {
                    ReadingStatus::Outlier
                } else if age_ok {
                    ReadingStatus::Used
                } else {
                    ReadingStatus::Stale
                };
                if status == ReadingStatus::Used {
                    fresh[nf] = price;
                    nf += 1;
                }
                Reading { oracle: s.oracle.clone(), price, timestamp: ts, status }
            }
            _ => Reading {
                oracle: s.oracle.clone(),
                price: 0,
                timestamp: 0,
                status: ReadingStatus::Missing,
            },
        };
        readings.push_back(r);
    }

    // first pass: median of all fresh readings
    let mut tmp = fresh;
    sort(&mut tmp[..nf]);
    let m0 = median(&tmp[..nf]);

    // second pass: drop outliers, median of the rest
    let mut kept = [0i128; MAX_SOURCES as usize];
    let mut nk = 0usize;
    let mut out: Vec<Reading> = Vec::new(env);
    for r in readings.iter() {
        let mut r = r;
        if r.status == ReadingStatus::Used {
            let dev = (r.price - m0).abs();
            if feed.max_dev_bps > 0 && dev * 10_000 > m0 * feed.max_dev_bps as i128 {
                r.status = ReadingStatus::Outlier;
            } else {
                kept[nk] = r.price;
                nk += 1;
            }
        }
        out.push_back(r);
    }
    sort(&mut kept[..nk]);
    let ok = nk as u32 >= feed.quorum && nk > 0;
    Health {
        price: if ok { median(&kept[..nk]) } else { 0 },
        used: nk as u32,
        quorum: feed.quorum,
        ok,
        readings: out,
        at: now,
    }
}

fn movable(env: &Env, g: &Guard, watch: &token::Client, me: &Address) -> i128 {
    if !is_live(env, g) {
        return 0;
    }
    let bal = watch.balance(&g.owner);
    let allow = watch.allowance(&g.owner, me);
    bal.min(allow).min(g.cap - sold(g)).max(0)
}

/// How much of the watched coin the guard has moved so far.
fn sold(g: &Guard) -> i128 {
    match &g.outcome {
        Outcome::Fired(f) => f.amount_in,
        Outcome::None => 0,
    }
}

/// Value of `amount_in` watched units in exit units, at oracle prices.
fn fair_value(env: &Env, g: &Guard, amount_in: i128, p_watch: i128, p_exit: i128) -> i128 {
    let dw = token::Client::new(env, &g.watch).decimals();
    let de = token::Client::new(env, &g.exit).decimals();
    let v = amount_in.checked_mul(p_watch).unwrap() / p_exit;
    if de >= dw {
        v.checked_mul(10i128.pow(de - dw)).unwrap()
    } else {
        v / 10i128.pow(dw - de)
    }
}

/// The least a swap of `amount_in` may return: its fair value minus the slippage limit.
fn floor_of(env: &Env, g: &Guard, amount_in: i128, p_watch: i128, p_exit: i128) -> i128 {
    fair_value(env, g, amount_in, p_watch, p_exit) * (10_000 - g.max_slippage_bps as i128) / 10_000
}

/// A guard may name only pools the Aquarius router made for exactly these two coins. They are
/// named when the guard is made, not looked up when it fires: anyone can open a pool on Aquarius,
/// and a crowd of them must not make a firing guard too dear to run.
fn check_pools(env: &Env, p: &NewGuard) {
    if p.pools.is_empty() {
        return;
    }
    let (watch, exit) = (p.watch.clone(), p.exit.clone());
    let coins = if watch < exit { vec![env, watch, exit] } else { vec![env, exit, watch] };
    let known = AquariusClient::new(env, &aquarius(env)).get_pools(&coins).values();
    for (i, pool) in p.pools.iter().enumerate() {
        if i as u32 >= MAX_POOLS || !known.contains(&pool) || p.pools.first_index_of(&pool) != Some(i as u32) {
            panic_with_error!(env, Error::BadPool);
        }
    }
}

/// The places of the watched and the exit coin in an Aquarius pool of the two.
fn places(g: &Guard) -> (u32, u32) {
    if g.watch < g.exit {
        (0, 1)
    } else {
        (1, 0)
    }
}

/// Where the guard can sell now. A pool Aquarius has paused still quotes, and then refuses the
/// swap: left in, it would hold up a guard that another pool would serve.
///
/// With each goes the most it could pay out: what an Aquarius pool holds of the exit coin. Such a
/// pool can be dear to ask, dearest about amounts beyond its means, and there the answer is known.
fn venues(env: &Env, g: &Guard) -> Vec<(Venue, i128)> {
    let mut out = vec![env, (Venue::Soroswap, i128::MAX)];
    for pool in g.pools.iter() {
        if let Ok(Ok(false)) = AquariusPoolClient::new(env, &pool).try_get_is_killed_swap() {
            let holds = token::Client::new(env, &g.exit).balance(&pool);
            out.push_back((Venue::Aquarius(pool), holds));
        }
    }
    out
}

/// What a venue would return for `amount_in` now (0 if it can't say).
fn quote(env: &Env, g: &Guard, at: &Venue, amount_in: i128) -> i128 {
    match at {
        Venue::None => 0,
        Venue::Soroswap => {
            match RouterClient::new(env, &router(env)).try_router_get_amounts_out(&amount_in, &g.path) {
                Ok(Ok(v)) => v.last().unwrap_or(0),
                _ => 0,
            }
        }
        Venue::Aquarius(pool) => {
            let (from, to) = places(g);
            match AquariusPoolClient::new(env, pool).try_estimate_swap(&from, &to, &(amount_in as u128)) {
                Ok(Ok(v)) => i128::try_from(v).unwrap_or(0),
                _ => 0,
            }
        }
    }
}

/// The venue that pays most for `amount_in`, and what it pays, if that is at least `min_out`.
fn best(env: &Env, g: &Guard, venues: &Vec<(Venue, i128)>, amount_in: i128, min_out: i128) -> Option<(Venue, i128)> {
    let mut best: Option<(Venue, i128)> = None;
    for (at, holds) in venues.iter() {
        if holds < min_out {
            continue;
        }
        let pays = quote(env, g, &at, amount_in);
        if pays >= min_out && best.as_ref().is_none_or(|b| pays > b.1) {
            best = Some((at, pays));
        }
    }
    best
}

/// How much of `amount` a venue that pays `pays` for it would really take. An Aquarius pool with
/// price ranges takes what its ranges hold and gives the rest back as change. Asked to sell only
/// what it takes, the guard keeps its allowance, and so its watch, over the rest.
fn takes(env: &Env, g: &Guard, at: &Venue, amount: i128, pays: i128) -> i128 {
    let Venue::Aquarius(pool) = at else { return amount };
    let (from, to) = places(g);
    let need = match AquariusPoolClient::new(env, pool).try_estimate_swap_strict_receive(&from, &to, &(pays as u128)) {
        Ok(Ok(v)) => i128::try_from(v).unwrap_or(amount),
        _ => amount,
    };
    // within 0.1% it is rounding, not a pool that ran dry
    if need > 0 && need < amount - amount / 1_000 {
        need
    } else {
        amount
    }
}

/// An amount one venue takes at the holder's floor.
struct Part {
    amount: i128,
    min_out: i128,
    quote: i128,
    at: Venue,
}

/// The biggest of all, a half, a quarter … of `all` that some venue takes at the floor, or none.
/// The contract picks the size and the venue, not the keeper, so nobody can choose to sell
/// someone's coins in crumbs or in the worse pool. The quotes only pick them: the swap itself is
/// still held to `min_out`.
///
/// A pool pays less for each coin the more it is given, so a size that is refused rules out every
/// bigger one. After `all`, the search halves the sizes that are left: five at most are asked
/// about, not eleven, and a poke stays within what one transaction may cost.
fn part_now(
    env: &Env,
    g: &Guard,
    venues: &Vec<(Venue, i128)>,
    all: i128,
    p_watch: i128,
    p_exit: i128,
) -> Option<Part> {
    let offer = |amount: i128| {
        let min_out = floor_of(env, g, amount, p_watch, p_exit);
        if min_out <= 0 {
            return None;
        }
        let (at, quote) = best(env, g, venues, amount, min_out)?;
        let amount = takes(env, g, &at, amount, quote);
        let min_out = floor_of(env, g, amount, p_watch, p_exit);
        Some(Part { amount, min_out, quote, at })
    };
    if let Some(part) = offer(all) {
        return Some(part);
    }
    // a part so small that its floor rounds to nothing is no part
    let (mut low, mut high) = (1, MAX_HALVINGS);
    while high > 0 && floor_of(env, g, all >> high, p_watch, p_exit) <= 0 {
        high -= 1;
    }
    let mut found = None;
    while low <= high {
        let halvings = (low + high) / 2;
        match offer(all >> halvings) {
            Some(part) => {
                found = Some(part);
                high = halvings - 1;
            }
            None => low = halvings + 1,
        }
    }
    found
}

/// Lets the very next contract call move `amount` of the watched coin from us to `to`, once.
/// Nothing may run in between.
fn allow_next(env: &Env, g: &Guard, me: &Address, to: Address, amount: i128) {
    env.authorize_as_current_contract(vec![
        env,
        InvokerContractAuthEntry::Contract(SubContractInvocation {
            context: ContractContext {
                contract: g.watch.clone(),
                fn_name: Symbol::new(env, "transfer"),
                args: (me.clone(), to, amount).into_val(env),
            },
            sub_invocations: vec![env],
        }),
    ]);
}

fn fire(env: &Env, g: &mut Guard, hw: &Health, keeper: &Address) -> PokeResult {
    // never flee into a coin that is itself below the trigger
    let he = health_of(env, &g.exit_feed);
    if !he.ok || he.price < g.trigger {
        panic_with_error!(env, Error::ExitUnhealthy);
    }
    let me = env.current_contract_address();
    let watch = token::Client::new(env, &g.watch);
    let exit = token::Client::new(env, &g.exit);
    let all = movable(env, g, &watch, &me);
    if all <= 0 {
        panic_with_error!(env, Error::NothingToMove);
    }
    let venues = venues(env, g);
    let Some(Part { amount, min_out, at, .. }) = part_now(env, g, &venues, all, hw.price, he.price) else {
        panic_with_error!(env, Error::SwapShort)
    };
    let left = all - amount;

    // pull the coin from the holder (the capped allowance set at creation)
    let kept = watch.balance(&me);
    watch.transfer_from(&me, &g.owner, &me, &amount);

    let before = exit.balance(&me);
    let now = env.ledger().timestamp();
    match &at {
        Venue::None => {}
        Venue::Soroswap => {
            let r = RouterClient::new(env, &router(env));
            let pair = r.router_pair_for(&g.path.get(0).unwrap(), &g.path.get(1).unwrap());
            allow_next(env, g, &me, pair, amount);
            r.swap_exact_tokens_for_tokens(&amount, &min_out, &g.path, &me, &(now + SWAP_DEADLINE));
        }
        Venue::Aquarius(pool) => {
            let (from, to) = places(g);
            allow_next(env, g, &me, pool.clone(), amount);
            AquariusPoolClient::new(env, pool).swap(&me, &from, &to, &(amount as u128), &(min_out as u128));
        }
    }
    let out = exit.balance(&me) - before;
    if out < min_out {
        panic_with_error!(env, Error::SwapShort);
    }
    // change from a pool that took less than it was given belongs to the holder, never to us
    let change = watch.balance(&me) - kept;
    if change > 0 {
        watch.transfer(&me, &g.owner, &change);
    }
    let amount = amount - change;

    let tip = out * g.tip_bps as i128 / 10_000;
    exit.transfer(&me, &g.owner, &(out - tip));
    if tip > 0 {
        exit.transfer(&me, keeper, &tip);
    }

    let (sold_in, sold_out, tips, parts) = match &g.outcome {
        Outcome::Fired(f) => (f.amount_in, f.amount_out, f.tip, f.parts),
        Outcome::None => (0, 0, 0, 0),
    };
    g.outcome = Outcome::Fired(FireRecord {
        at: now,
        price: hw.price,
        amount_in: sold_in + amount,
        amount_out: sold_out + out - tip,
        tip: tips + tip,
        keeper: keeper.clone(),
        parts: parts + 1,
    });
    if left == 0 {
        g.state = GuardState::Fired;
        env.storage()
            .persistent()
            .remove(&Key::Live(g.owner.clone(), g.watch.clone()));
    }
    save(env, g);
    GuardFired {
        id: g.id,
        owner: g.owner.clone(),
        price: hw.price,
        amount_in: amount,
        amount_out: out - tip,
        tip,
        keeper: keeper.clone(),
        left,
        at,
    }
    .publish(env);
    if left == 0 {
        PokeResult::Fired
    } else {
        PokeResult::FiredPart
    }
}

#[cfg(test)]
mod test;
