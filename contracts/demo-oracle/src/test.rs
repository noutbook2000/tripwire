extern crate std;

use super::*;
use soroban_sdk::{
    symbol_short,
    testutils::{Address as _, Ledger},
    Env,
};

fn setup(open: bool) -> (Env, DemoOracleClient<'static>, Address) {
    let env = Env::default();
    env.mock_all_auths();
    env.ledger().set_timestamp(1_000);
    let admin = Address::generate(&env);
    let id = env.register(
        DemoOracle,
        (
            admin.clone(),
            Asset::Other(symbol_short!("USD")),
            14u32,
            300u32,
            open,
        ),
    );
    let client = DemoOracleClient::new(&env, &id);
    (env, client, admin)
}

#[test]
fn sep40_reads() {
    let (env, o, admin) = setup(false);
    let a = Asset::Other(symbol_short!("DUSD"));
    assert_eq!(o.decimals(), 14);
    assert_eq!(o.resolution(), 300);
    assert_eq!(o.base(), Asset::Other(symbol_short!("USD")));
    assert_eq!(o.lastprice(&a), None);

    o.set_price(&admin, &a, &100_000_000_000_000);
    env.ledger().set_timestamp(1_300);
    o.set_price(&admin, &a, &93_000_000_000_000);

    assert_eq!(
        o.lastprice(&a),
        Some(PriceData { price: 93_000_000_000_000, timestamp: 1_300 })
    );
    assert_eq!(o.price(&a, &1_299).unwrap().price, 100_000_000_000_000);
    let p = o.prices(&a, &5).unwrap();
    assert_eq!(p.len(), 2);
    assert_eq!(p.get(0).unwrap().timestamp, 1_300);
    assert_eq!(o.assets().len(), 1);
    assert_eq!(o.last_timestamp(), 1_300);
}

#[test]
fn closed_feed_rejects_strangers() {
    let (env, o, _admin) = setup(false);
    let stranger = Address::generate(&env);
    let r = o.try_set_price(&stranger, &Asset::Other(symbol_short!("DUSD")), &1);
    assert_eq!(r, Err(Ok(Error::NotAllowed.into())));
}

#[test]
fn open_feed_accepts_anyone_and_keeps_history_short() {
    let (env, o, _admin) = setup(true);
    let anyone = Address::generate(&env);
    let a = Asset::Other(symbol_short!("DUSD"));
    for i in 0..30u64 {
        env.ledger().set_timestamp(2_000 + i);
        o.set_price(&anyone, &a, &(1 + i as i128));
    }
    assert_eq!(o.prices(&a, &100).unwrap().len(), HISTORY);
    assert_eq!(o.lastprice(&a).unwrap().price, 30);
}

#[test]
fn same_second_write_replaces() {
    let (_env, o, admin) = setup(false);
    let a = Asset::Other(symbol_short!("DUSD"));
    o.set_price(&admin, &a, &5);
    o.set_price(&admin, &a, &7);
    assert_eq!(o.prices(&a, &10).unwrap().len(), 1);
    assert_eq!(o.lastprice(&a).unwrap().price, 7);
}

#[test]
fn rejects_non_positive_price() {
    let (_env, o, admin) = setup(false);
    let r = o.try_set_price(&admin, &Asset::Other(symbol_short!("DUSD")), &0);
    assert_eq!(r, Err(Ok(Error::BadPrice.into())));
}
