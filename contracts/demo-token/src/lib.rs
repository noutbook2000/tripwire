//! Demo stablecoin for the testnet demo: a plain SEP-41 token plus a public faucet,
//! so anyone can get some without trustlines or an issuer. Tripwire itself works with
//! any SEP-41 token, Stellar Asset Contracts (USDC, PYUSD, USDT0, ...) included.
#![no_std]

use soroban_sdk::{
    contract, contracterror, contractevent, contractimpl, contracttype, panic_with_error,
    Address, Env, MuxedAddress, String,
};

#[contracttype]
#[derive(Clone)]
enum Key {
    Admin,
    Name,
    Symbol,
    Decimals,
    FaucetAmount,
    Balance(Address),
    Allowance(Address, Address),
    LastDrip(Address),
}

#[contracttype]
#[derive(Clone)]
struct Allowance {
    amount: i128,
    expiration_ledger: u32,
}

#[contracterror]
#[derive(Copy, Clone, Debug, Eq, PartialEq, PartialOrd, Ord)]
#[repr(u32)]
pub enum Error {
    NegativeAmount = 1,
    InsufficientBalance = 2,
    InsufficientAllowance = 3,
    BadExpiration = 4,
    FaucetCooldown = 5,
}

#[contractevent(data_format = "single-value")]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Transfer {
    #[topic]
    pub from: Address,
    #[topic]
    pub to: Address,
    pub amount: i128,
}

#[contractevent(data_format = "single-value")]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Mint {
    #[topic]
    pub to: Address,
    pub amount: i128,
}

#[contractevent(data_format = "single-value")]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Burn {
    #[topic]
    pub from: Address,
    pub amount: i128,
}

#[contractevent(data_format = "vec")]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Approve {
    #[topic]
    pub from: Address,
    #[topic]
    pub spender: Address,
    pub amount: i128,
    pub expiration_ledger: u32,
}

const DAY: u32 = 17_280;
/// One faucet drip per address per hour.
pub const FAUCET_COOLDOWN: u64 = 3_600;

#[contract]
pub struct DemoToken;

#[contractimpl]
impl DemoToken {
    pub fn __constructor(
        env: Env,
        admin: Address,
        name: String,
        symbol: String,
        decimals: u32,
        faucet_amount: i128,
    ) {
        let s = env.storage().instance();
        s.set(&Key::Admin, &admin);
        s.set(&Key::Name, &name);
        s.set(&Key::Symbol, &symbol);
        s.set(&Key::Decimals, &decimals);
        s.set(&Key::FaucetAmount, &faucet_amount);
    }

    // ---- demo extras ----

    /// Admin mint (used to seed the demo pool).
    pub fn mint(env: Env, to: Address, amount: i128) {
        Self::admin(env.clone()).require_auth();
        check_amount(&env, amount);
        add_balance(&env, &to, amount);
        Mint { to, amount }.publish(&env);
    }

    /// Anyone can take `faucet_amount` once an hour.
    pub fn faucet(env: Env, to: Address) -> i128 {
        to.require_auth();
        let now = env.ledger().timestamp();
        let key = Key::LastDrip(to.clone());
        if let Some(last) = env.storage().temporary().get::<_, u64>(&key) {
            if now < last + FAUCET_COOLDOWN {
                panic_with_error!(&env, Error::FaucetCooldown);
            }
        }
        env.storage().temporary().set(&key, &now);
        env.storage().temporary().extend_ttl(&key, 1_000, 1_000);
        let amount: i128 = env.storage().instance().get(&Key::FaucetAmount).unwrap();
        add_balance(&env, &to, amount);
        Mint { to, amount }.publish(&env);
        amount
    }

    pub fn admin(env: Env) -> Address {
        env.storage().instance().get(&Key::Admin).unwrap()
    }

    // ---- SEP-41 ----

    pub fn allowance(env: Env, from: Address, spender: Address) -> i128 {
        read_allowance(&env, &from, &spender).amount
    }

    pub fn approve(env: Env, from: Address, spender: Address, amount: i128, expiration_ledger: u32) {
        from.require_auth();
        check_amount(&env, amount);
        let seq = env.ledger().sequence();
        if amount > 0 && expiration_ledger < seq {
            panic_with_error!(&env, Error::BadExpiration);
        }
        let key = Key::Allowance(from.clone(), spender.clone());
        env.storage().temporary().set(
            &key,
            &Allowance { amount, expiration_ledger },
        );
        if amount > 0 {
            let live_for = expiration_ledger - seq;
            env.storage().temporary().extend_ttl(&key, live_for, live_for);
        }
        Approve { from, spender, amount, expiration_ledger }.publish(&env);
    }

    pub fn balance(env: Env, id: Address) -> i128 {
        read_balance(&env, &id)
    }

    pub fn transfer(env: Env, from: Address, to: MuxedAddress, amount: i128) {
        from.require_auth();
        check_amount(&env, amount);
        let to = to.address();
        sub_balance(&env, &from, amount);
        add_balance(&env, &to, amount);
        Transfer { from, to, amount }.publish(&env);
    }

    pub fn transfer_from(env: Env, spender: Address, from: Address, to: Address, amount: i128) {
        spender.require_auth();
        check_amount(&env, amount);
        spend_allowance(&env, &from, &spender, amount);
        sub_balance(&env, &from, amount);
        add_balance(&env, &to, amount);
        Transfer { from, to, amount }.publish(&env);
    }

    pub fn burn(env: Env, from: Address, amount: i128) {
        from.require_auth();
        check_amount(&env, amount);
        sub_balance(&env, &from, amount);
        Burn { from, amount }.publish(&env);
    }

    pub fn burn_from(env: Env, spender: Address, from: Address, amount: i128) {
        spender.require_auth();
        check_amount(&env, amount);
        spend_allowance(&env, &from, &spender, amount);
        sub_balance(&env, &from, amount);
        Burn { from, amount }.publish(&env);
    }

    pub fn decimals(env: Env) -> u32 {
        env.storage().instance().get(&Key::Decimals).unwrap()
    }

    pub fn name(env: Env) -> String {
        env.storage().instance().get(&Key::Name).unwrap()
    }

    pub fn symbol(env: Env) -> String {
        env.storage().instance().get(&Key::Symbol).unwrap()
    }
}

fn check_amount(env: &Env, amount: i128) {
    if amount < 0 {
        panic_with_error!(env, Error::NegativeAmount);
    }
}

fn read_balance(env: &Env, id: &Address) -> i128 {
    let key = Key::Balance(id.clone());
    match env.storage().persistent().get::<_, i128>(&key) {
        Some(b) => {
            env.storage().persistent().extend_ttl(&key, 7 * DAY, 30 * DAY);
            b
        }
        None => 0,
    }
}

fn write_balance(env: &Env, id: &Address, amount: i128) {
    let key = Key::Balance(id.clone());
    env.storage().persistent().set(&key, &amount);
    env.storage().persistent().extend_ttl(&key, 7 * DAY, 30 * DAY);
}

fn add_balance(env: &Env, id: &Address, amount: i128) {
    let b = read_balance(env, id);
    write_balance(env, id, b.checked_add(amount).unwrap());
}

fn sub_balance(env: &Env, id: &Address, amount: i128) {
    let b = read_balance(env, id);
    if b < amount {
        panic_with_error!(env, Error::InsufficientBalance);
    }
    write_balance(env, id, b - amount);
}

fn read_allowance(env: &Env, from: &Address, spender: &Address) -> Allowance {
    let key = Key::Allowance(from.clone(), spender.clone());
    match env.storage().temporary().get::<_, Allowance>(&key) {
        Some(a) if a.expiration_ledger >= env.ledger().sequence() => a,
        Some(a) => Allowance { amount: 0, expiration_ledger: a.expiration_ledger },
        None => Allowance { amount: 0, expiration_ledger: 0 },
    }
}

fn spend_allowance(env: &Env, from: &Address, spender: &Address, amount: i128) {
    let a = read_allowance(env, from, spender);
    if a.amount < amount {
        panic_with_error!(env, Error::InsufficientAllowance);
    }
    if amount > 0 {
        let key = Key::Allowance(from.clone(), spender.clone());
        env.storage().temporary().set(
            &key,
            &Allowance { amount: a.amount - amount, expiration_ledger: a.expiration_ledger },
        );
    }
}

#[cfg(test)]
mod test;
