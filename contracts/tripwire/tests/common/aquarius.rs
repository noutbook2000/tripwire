//! Stand-ins for the Aquarius router and its pools, with the same auth flow, for the unit and
//! random tests. (`tests/mainnet.rs` runs the real contracts.)
//!
//! A real pool does `user.require_auth()` and then `token.transfer(user, pool, in_amount)`, so the
//! caller must pre-authorize that nested transfer, as with Soroswap.

use soroban_sdk::{
    contract, contractimpl, symbol_short, token::TokenClient, Address, BytesN, Env, Map, Vec,
};

#[contract]
pub struct MockAquarius;

#[contractimpl]
impl MockAquarius {
    /// Lists `pool` under its two coins, as if this router had made it.
    pub fn list(env: Env, pool: Address) {
        let coins = MockPoolClient::new(&env, &pool).coins();
        let mut pools = Self::get_pools(env.clone(), coins.clone());
        let n = pools.len() as u8;
        pools.set(BytesN::from_array(&env, &[n; 32]), pool);
        env.storage().persistent().set(&coins, &pools);
    }

    /// Like the real one, it knows a pair by its coins in address order only.
    pub fn get_pools(env: Env, tokens: Vec<Address>) -> Map<BytesN<32>, Address> {
        env.storage().persistent().get(&tokens).unwrap_or(Map::new(&env))
    }
}

/// A constant-product pool with a 0.1% fee. Told to, it runs dry like a pool with price ranges:
/// it takes no more than its limit, pays for that, and gives the rest back.
#[contract]
pub struct MockPool;

#[contractimpl]
impl MockPool {
    pub fn __constructor(env: Env, a: Address, b: Address) {
        let coins = if a < b { Vec::from_array(&env, [a, b]) } else { Vec::from_array(&env, [b, a]) };
        env.storage().instance().set(&symbol_short!("coins"), &coins);
        env.storage().instance().set(&symbol_short!("paused"), &false);
    }

    pub fn coins(env: Env) -> Vec<Address> {
        env.storage().instance().get(&symbol_short!("coins")).unwrap()
    }

    /// The pool counts `amount` of `coin` as its reserve, and every swap moves its price.
    pub fn set_reserve(env: Env, coin: Address, amount: i128) {
        env.storage().instance().set(&coin, &amount);
    }

    pub fn pause(env: Env, paused: bool) {
        env.storage().instance().set(&symbol_short!("paused"), &paused);
    }

    pub fn set_limit(env: Env, amount: i128) {
        env.storage().instance().set(&symbol_short!("limit"), &amount);
    }

    /// The pool stops saying how much it needs for a payout.
    pub fn set_mute(env: Env) {
        env.storage().instance().set(&symbol_short!("mute"), &true);
    }

    /// Swaps pay `bps` less than the quote and don't check the caller's minimum.
    pub fn set_short(env: Env, bps: i128) {
        env.storage().instance().set(&symbol_short!("short"), &bps);
    }

    pub fn get_is_killed_swap(env: Env) -> bool {
        env.storage().instance().get(&symbol_short!("paused")).unwrap()
    }

    /// Quotes even while the pool is paused, as the real one does.
    pub fn estimate_swap(env: Env, in_idx: u32, out_idx: u32, in_amount: u128) -> u128 {
        let (x, y) = (Self::reserve(&env, in_idx), Self::reserve(&env, out_idx));
        let paid = Self::used(&env, in_amount) * 999;
        (y * paid / (x * 1_000 + paid)) as u128
    }

    /// The least that buys `out_amount`.
    pub fn estimate_swap_strict_receive(env: Env, in_idx: u32, out_idx: u32, out_amount: u128) -> u128 {
        assert!(!env.storage().instance().has(&symbol_short!("mute")), "won't say");
        let (x, y) = (Self::reserve(&env, in_idx), Self::reserve(&env, out_idx));
        let out = out_amount as i128;
        let left = (y - out) * 999;
        ((x * 1_000 * out + left - 1) / left) as u128
    }

    pub fn swap(env: Env, user: Address, in_idx: u32, out_idx: u32, in_amount: u128, out_min: u128) -> u128 {
        user.require_auth();
        assert!(!Self::get_is_killed_swap(env.clone()), "paused");
        let mut out = Self::estimate_swap(env.clone(), in_idx, out_idx, in_amount);
        match env.storage().instance().get::<_, i128>(&symbol_short!("short")) {
            Some(bps) => out = out * (10_000 - bps) as u128 / 10_000,
            None => assert!(out >= out_min, "insufficient output"),
        }
        let me = env.current_contract_address();
        let coins = Self::coins(env.clone());
        let (from, to) = (coins.get(in_idx).unwrap(), coins.get(out_idx).unwrap());
        let (x, y) = (Self::reserve(&env, in_idx), Self::reserve(&env, out_idx));
        let used = Self::used(&env, in_amount);
        TokenClient::new(&env, &from).transfer(&user, &me, &(in_amount as i128));
        if used < in_amount as i128 {
            TokenClient::new(&env, &from).transfer(&me, &user, &(in_amount as i128 - used));
        }
        TokenClient::new(&env, &to).transfer(&me, &user, &(out as i128));
        Self::set_reserve(env.clone(), from, x + used);
        Self::set_reserve(env, to, y - out as i128);
        out
    }

    fn used(env: &Env, in_amount: u128) -> i128 {
        let limit = env.storage().instance().get(&symbol_short!("limit")).unwrap_or(i128::MAX);
        limit.min(in_amount as i128)
    }

    fn reserve(env: &Env, idx: u32) -> i128 {
        let coin = Self::coins(env.clone()).get(idx).unwrap();
        env.storage().instance().get(&coin).unwrap_or(0)
    }
}
