//! Demo price feed with the SEP-40 read interface (the one Reflector and RedStone use).
//!
//! It exists only so the testnet demo can show a depeg on demand: whoever is allowed can
//! write a price, and Tripwire reads it exactly like it would read a production oracle.
//! An "open" feed lets anyone write, which is what the public demo uses. Never point a
//! real guard at a feed like this.
#![no_std]

use soroban_sdk::{
    contract, contracterror, contractevent, contractimpl, contracttype, panic_with_error,
    Address, Env, Symbol, Vec,
};

/// SEP-40 asset identifier.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub enum Asset {
    Stellar(Address),
    Other(Symbol),
}

/// SEP-40 price record. `timestamp` is in seconds.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct PriceData {
    pub price: i128,
    pub timestamp: u64,
}

#[contracttype]
#[derive(Clone)]
enum Key {
    Admin,
    Open,
    Base,
    Decimals,
    Resolution,
    Assets,
    LastTimestamp,
    History(Asset),
}

#[contracterror]
#[derive(Copy, Clone, Debug, Eq, PartialEq, PartialOrd, Ord)]
#[repr(u32)]
pub enum Error {
    NotAllowed = 1,
    BadPrice = 2,
}

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct PriceSet {
    #[topic]
    pub asset: Asset,
    pub price: i128,
    pub by: Address,
}

/// How many records each asset keeps for `prices()`.
const HISTORY: u32 = 24;
const DAY: u32 = 17_280;

#[contract]
pub struct DemoOracle;

#[contractimpl]
impl DemoOracle {
    pub fn __constructor(
        env: Env,
        admin: Address,
        base: Asset,
        decimals: u32,
        resolution: u32,
        open: bool,
    ) {
        let s = env.storage().instance();
        s.set(&Key::Admin, &admin);
        s.set(&Key::Open, &open);
        s.set(&Key::Base, &base);
        s.set(&Key::Decimals, &decimals);
        s.set(&Key::Resolution, &resolution);
        s.set(&Key::Assets, &Vec::<Asset>::new(&env));
        s.set(&Key::LastTimestamp, &0u64);
    }

    /// Write a new price for `asset`. Allowed for the admin, or for anyone on an open feed.
    pub fn set_price(env: Env, caller: Address, asset: Asset, price: i128) {
        caller.require_auth();
        let s = env.storage().instance();
        let open: bool = s.get(&Key::Open).unwrap_or(false);
        let admin: Address = s.get(&Key::Admin).unwrap();
        if !open && caller != admin {
            panic_with_error!(&env, Error::NotAllowed);
        }
        if price <= 0 {
            panic_with_error!(&env, Error::BadPrice);
        }
        let now = env.ledger().timestamp();
        let key = Key::History(asset.clone());
        let mut hist: Vec<PriceData> = env
            .storage()
            .persistent()
            .get(&key)
            .unwrap_or(Vec::new(&env));
        if hist.is_empty() {
            let mut assets: Vec<Asset> = s.get(&Key::Assets).unwrap();
            assets.push_back(asset.clone());
            s.set(&Key::Assets, &assets);
        }
        // One record per timestamp: a second write in the same second replaces the first.
        if let Some(last) = hist.last() {
            if last.timestamp == now {
                hist.pop_back();
            }
        }
        hist.push_back(PriceData { price, timestamp: now });
        while hist.len() > HISTORY {
            hist.pop_front();
        }
        env.storage().persistent().set(&key, &hist);
        env.storage().persistent().extend_ttl(&key, 7 * DAY, 30 * DAY);
        s.set(&Key::LastTimestamp, &now);
        s.extend_ttl(7 * DAY, 30 * DAY);
        PriceSet { asset, price, by: caller }.publish(&env);
    }

    // ---- SEP-40 read interface ----

    pub fn base(env: Env) -> Asset {
        env.storage().instance().get(&Key::Base).unwrap()
    }

    pub fn assets(env: Env) -> Vec<Asset> {
        env.storage().instance().get(&Key::Assets).unwrap()
    }

    pub fn decimals(env: Env) -> u32 {
        env.storage().instance().get(&Key::Decimals).unwrap()
    }

    pub fn resolution(env: Env) -> u32 {
        env.storage().instance().get(&Key::Resolution).unwrap()
    }

    pub fn last_timestamp(env: Env) -> u64 {
        env.storage().instance().get(&Key::LastTimestamp).unwrap_or(0)
    }

    pub fn lastprice(env: Env, asset: Asset) -> Option<PriceData> {
        Self::history(&env, asset).last()
    }

    /// The latest record at or before `timestamp`.
    pub fn price(env: Env, asset: Asset, timestamp: u64) -> Option<PriceData> {
        let hist = Self::history(&env, asset);
        let mut found = None;
        for p in hist.iter() {
            if p.timestamp <= timestamp {
                found = Some(p);
            }
        }
        found
    }

    /// Up to `records` latest records, newest first (as Reflector returns them).
    pub fn prices(env: Env, asset: Asset, records: u32) -> Option<Vec<PriceData>> {
        let hist = Self::history(&env, asset);
        if hist.is_empty() {
            return None;
        }
        let mut out = Vec::new(&env);
        let n = hist.len();
        let take = if records < n { records } else { n };
        for i in 0..take {
            out.push_back(hist.get(n - 1 - i).unwrap());
        }
        Some(out)
    }

    // ---- extras ----

    pub fn admin(env: Env) -> Address {
        env.storage().instance().get(&Key::Admin).unwrap()
    }

    pub fn is_open(env: Env) -> bool {
        env.storage().instance().get(&Key::Open).unwrap_or(false)
    }

    fn history(env: &Env, asset: Asset) -> Vec<PriceData> {
        env.storage()
            .persistent()
            .get(&Key::History(asset))
            .unwrap_or(Vec::new(env))
    }
}

#[cfg(test)]
mod test;
