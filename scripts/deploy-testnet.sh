#!/usr/bin/env bash
# Deploys the whole testnet demo and writes deployments/testnet.json:
#   two demo stablecoins (DUSD watched, SAFE exit), three open demo price feeds,
#   the Tripwire contract wired to the live Soroswap and Aquarius testnet routers, the two
#   markets, and a DUSD/SAFE Soroswap pool. scripts/aquarius-pool.sh then adds one on Aquarius.
#
# Usage: scripts/deploy-testnet.sh [identity]     (default identity: tw-admin)
# The identity must exist in the Stellar CLI and hold testnet XLM
# (stellar keys generate tw-admin --network testnet --fund).
set -euo pipefail
cd "$(dirname "$0")/.."

NET=testnet
ADMIN=${1:-tw-admin}
ADMIN_ADDR=$(stellar keys address "$ADMIN")
ROUTER=CCJUD55AG6W5HAI5LRVNKAE5WDP5XGZBUDS5WNTIVDU7O264UZZE7BRD   # Soroswap router (testnet)
AQUARIUS=CBCFTQSPDBAIZ6R6PJQKSQWKNKWH2QIV3I4J72SHWBIK3ADRRAM5A6GD # Aquarius router (testnet)
ONE=100000000000000          # 1.00 USD at 14 decimals
UNIT=10000000                # 1 token at 7 decimals
MAX_AGE=259200               # 3 days: demo feeds are only written when someone moves them
MAX_DEV=200                  # a feed more than 2% off the median is ignored
WASM=target/wasm32v1-none/release

say() { printf '\n== %s\n' "$*"; }
inv() { stellar contract invoke --network "$NET" --source-account "$ADMIN" --id "$@"; }

say "build"
stellar contract build >/dev/null

say "demo tokens"
DUSD=$(stellar contract deploy --network $NET --source-account "$ADMIN" --wasm $WASM/demo_token.wasm -- \
  --admin "$ADMIN_ADDR" --name "Demo Dollar" --symbol DUSD --decimals 7 --faucet_amount $((1000 * UNIT)))
SAFE=$(stellar contract deploy --network $NET --source-account "$ADMIN" --wasm $WASM/demo_token.wasm -- \
  --admin "$ADMIN_ADDR" --name "Safe Dollar" --symbol SAFE --decimals 7 --faucet_amount $((1000 * UNIT)))
echo "DUSD $DUSD"; echo "SAFE $SAFE"

say "three open demo feeds"
FEEDS=()
for n in A B C; do
  F=$(stellar contract deploy --network $NET --source-account "$ADMIN" --wasm $WASM/demo_oracle.wasm -- \
    --admin "$ADMIN_ADDR" --base '{"Other":"USD"}' --decimals 14 --resolution 300 --open true)
  echo "feed $n $F"
  FEEDS+=("$F")
done

say "tripwire"
TW=$(stellar contract deploy --network $NET --source-account "$ADMIN" --wasm $WASM/tripwire.wasm -- \
  --admin "$ADMIN_ADDR" --router $ROUTER --aquarius $AQUARIUS)
echo "tripwire $TW"

say "prices at 1.00"
for F in "${FEEDS[@]}"; do
  for T in "$DUSD" "$SAFE"; do
    inv "$F" -- set_price --caller "$ADMIN_ADDR" --asset "{\"Stellar\":\"$T\"}" --price $ONE >/dev/null
  done
done

say "markets"
for T in "$DUSD" "$SAFE"; do
  SRC="[{\"oracle\":\"${FEEDS[0]}\",\"asset\":{\"Stellar\":\"$T\"}},{\"oracle\":\"${FEEDS[1]}\",\"asset\":{\"Stellar\":\"$T\"}},{\"oracle\":\"${FEEDS[2]}\",\"asset\":{\"Stellar\":\"$T\"}}]"
  inv "$TW" -- set_market --token "$T" --sources "$SRC" --quorum 2 --max_age $MAX_AGE --max_dev_bps $MAX_DEV >/dev/null
done

say "Soroswap pool DUSD/SAFE"
POOL=$((100000 * UNIT))
inv "$DUSD" -- mint --to "$ADMIN_ADDR" --amount $POOL >/dev/null
inv "$SAFE" -- mint --to "$ADMIN_ADDR" --amount $POOL >/dev/null
DEADLINE=$(( $(date +%s) + 900 ))
inv $ROUTER -- add_liquidity --token_a "$DUSD" --token_b "$SAFE" \
  --amount_a_desired $POOL --amount_b_desired $POOL --amount_a_min 0 --amount_b_min 0 \
  --to "$ADMIN_ADDR" --deadline $DEADLINE >/dev/null
PAIR=$(inv $ROUTER --send=no -- router_pair_for --token_a "$DUSD" --token_b "$SAFE" | tr -d '"')
echo "pair $PAIR"

say "write deployments/testnet.json"
mkdir -p deployments
cat > deployments/testnet.json <<EOF
{
  "network": "testnet",
  "passphrase": "Test SDF Network ; September 2015",
  "rpc": "https://soroban-testnet.stellar.org",
  "tripwire": "$TW",
  "router": "$ROUTER",
  "aquarius": "$AQUARIUS",
  "pair": "$PAIR",
  "pools": [],
  "tokens": { "DUSD": "$DUSD", "SAFE": "$SAFE" },
  "feeds": ["${FEEDS[0]}", "${FEEDS[1]}", "${FEEDS[2]}"],
  "admin": "$ADMIN_ADDR",
  "deployedAt": "$(date -u +%Y-%m-%dT%H:%M:%SZ)"
}
EOF
cat deployments/testnet.json
