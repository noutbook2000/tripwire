extern crate std;

use super::*;
use soroban_sdk::{
    testutils::{Address as _, Ledger},
    Env, String,
};

fn setup() -> (Env, DemoTokenClient<'static>, Address) {
    let env = Env::default();
    env.mock_all_auths();
    env.ledger().set_timestamp(10_000);
    env.ledger().set_sequence_number(100);
    let admin = Address::generate(&env);
    let id = env.register(
        DemoToken,
        (
            admin.clone(),
            String::from_str(&env, "Demo Dollar"),
            String::from_str(&env, "DUSD"),
            7u32,
            1_000_0000000i128,
        ),
    );
    (env.clone(), DemoTokenClient::new(&env, &id), admin)
}

#[test]
fn metadata_and_mint() {
    let (env, t, _admin) = setup();
    assert_eq!(t.decimals(), 7);
    assert_eq!(t.symbol(), String::from_str(&env, "DUSD"));
    let u = Address::generate(&env);
    t.mint(&u, &5);
    assert_eq!(t.balance(&u), 5);
}

#[test]
fn faucet_has_a_cooldown() {
    let (env, t, _admin) = setup();
    let u = Address::generate(&env);
    assert_eq!(t.faucet(&u), 1_000_0000000);
    assert_eq!(t.try_faucet(&u), Err(Ok(Error::FaucetCooldown.into())));
    env.ledger().set_timestamp(10_000 + FAUCET_COOLDOWN);
    t.faucet(&u);
    assert_eq!(t.balance(&u), 2_000_0000000);
}

#[test]
fn transfer_and_allowance() {
    let (env, t, _admin) = setup();
    let a = Address::generate(&env);
    let b = Address::generate(&env);
    let s = Address::generate(&env);
    t.mint(&a, &100);
    t.transfer(&a, &b, &30);
    assert_eq!(t.balance(&a), 70);
    assert_eq!(t.balance(&b), 30);
    assert_eq!(t.try_transfer(&a, &b, &71), Err(Ok(Error::InsufficientBalance.into())));

    t.approve(&a, &s, &50, &200);
    assert_eq!(t.allowance(&a, &s), 50);
    t.transfer_from(&s, &a, &b, &20);
    assert_eq!(t.allowance(&a, &s), 30);
    assert_eq!(t.try_transfer_from(&s, &a, &b, &31), Err(Ok(Error::InsufficientAllowance.into())));

    // allowance lapses after its ledger
    env.ledger().set_sequence_number(201);
    assert_eq!(t.allowance(&a, &s), 0);
}

#[test]
fn approve_rejects_past_expiration() {
    let (env, t, _admin) = setup();
    let a = Address::generate(&env);
    let s = Address::generate(&env);
    assert_eq!(t.try_approve(&a, &s, &1, &99), Err(Ok(Error::BadExpiration.into())));
    // revoking with amount 0 is always fine
    t.approve(&a, &s, &0, &0);
}

#[test]
fn burn() {
    let (env, t, _admin) = setup();
    let a = Address::generate(&env);
    t.mint(&a, &10);
    t.burn(&a, &4);
    assert_eq!(t.balance(&a), 6);
}
