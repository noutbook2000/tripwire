//! A stand-in for the Soroswap router, with the same auth flow, for the unit and random tests.
//! (`tests/soroswap.rs` runs the real contracts.)
//!
//! The real router does `to.require_auth()` and then `token.transfer(to, pair, amount_in)`, so the
//! caller must pre-authorize that nested transfer. This one does the same, with itself as the
//! "pair". It pays at a settable rate, or as a constant-product pool with Soroswap's 0.3% fee.

use soroban_sdk::{contract, contractimpl, symbol_short, token::TokenClient, vec, Address, Env, Vec};

#[contract]
pub struct MockRouter;

#[contractimpl]
impl MockRouter {
    /// Every amount is swapped at `num / den`.
    pub fn set_rate(env: Env, num: i128, den: i128) {
        env.storage().instance().remove(&symbol_short!("pool"));
        env.storage().instance().set(&symbol_short!("rate"), &(num, den));
    }

    /// The pool holds `watch` and `exit` coins, and every swap moves its price.
    pub fn set_pool(env: Env, watch: i128, exit: i128) {
        env.storage().instance().set(&symbol_short!("pool"), &(watch, exit));
    }

    /// Swaps pay `bps` less than the quote and don't check the caller's minimum.
    pub fn set_short(env: Env, bps: i128) {
        env.storage().instance().set(&symbol_short!("short"), &bps);
    }

    pub fn router_pair_for(env: Env, _a: Address, _b: Address) -> Address {
        env.current_contract_address()
    }

    pub fn router_get_amounts_out(env: Env, amount_in: i128, _path: Vec<Address>) -> Vec<i128> {
        vec![&env, amount_in, Self::out(&env, amount_in)]
    }

    pub fn swap_exact_tokens_for_tokens(
        env: Env,
        amount_in: i128,
        amount_out_min: i128,
        path: Vec<Address>,
        to: Address,
        deadline: u64,
    ) -> Vec<i128> {
        to.require_auth();
        assert!(env.ledger().timestamp() <= deadline, "expired");
        let mut out = Self::out(&env, amount_in);
        match env.storage().instance().get::<_, i128>(&symbol_short!("short")) {
            Some(bps) => out = out * (10_000 - bps) / 10_000,
            None => assert!(out >= amount_out_min, "insufficient output"),
        }
        let me = env.current_contract_address();
        TokenClient::new(&env, &path.get(0).unwrap()).transfer(&to, &me, &amount_in);
        TokenClient::new(&env, &path.get(path.len() - 1).unwrap()).transfer(&me, &to, &out);
        if let Some((x, y)) = Self::pool(&env) {
            Self::set_pool(env.clone(), x + amount_in, y - out);
        }
        vec![&env, amount_in, out]
    }

    fn pool(env: &Env) -> Option<(i128, i128)> {
        env.storage().instance().get(&symbol_short!("pool"))
    }

    fn out(env: &Env, amount_in: i128) -> i128 {
        if let Some((x, y)) = Self::pool(env) {
            let paid = amount_in * 997;
            return y * paid / (x * 1_000 + paid);
        }
        let (num, den): (i128, i128) = env.storage().instance().get(&symbol_short!("rate")).unwrap_or((1, 1));
        amount_in * num / den
    }
}
