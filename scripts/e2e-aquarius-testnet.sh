#!/usr/bin/env bash
# A guard that may sell on both exchanges, on testnet, against the real Soroswap and Aquarius pools:
# the price drops, the contract asks both, sells where it pays more, and the event says where.
# Run scripts/aquarius-pool.sh once and scripts/e2e-testnet.sh first (it fills the holder).
#
# Usage: scripts/e2e-aquarius-testnet.sh [holder] [keeper]   (defaults: tw-holder, tw-keeper)
set -euo pipefail
cd "$(dirname "$0")/.."

NET=testnet
HOLDER=${1:-tw-holder}
KEEPER=${2:-tw-keeper}
D=deployments/testnet.json
j() { python3 -c "import json,sys; d=json.load(open('$D')); print($1)"; }
TW=$(j 'd["tripwire"]'); DUSD=$(j 'd["tokens"]["DUSD"]'); SAFE=$(j 'd["tokens"]["SAFE"]')
FEEDS=$(j '" ".join(d["feeds"])'); RPC=$(j 'd["rpc"]'); ROUTER=$(j 'd["router"]')
POOLS=$(j 'json.dumps(d["pools"], separators=(",", ":"))'); POOL=$(j 'd["pools"][0]')
H=$(stellar keys address "$HOLDER"); K=$(stellar keys address "$KEEPER")
CAP=5000000000 # 500 DUSD

say() { printf '\n== %s\n' "$*"; }
as() { local who=$1; shift; stellar contract invoke --network $NET --source-account "$who" --id "$@"; }
feeds() { for F in $FEEDS; do as "$KEEPER" "$F" -- set_price --caller "$K" --asset "{\"Stellar\":\"$1\"}" --price "$2" >/dev/null; done; }
ledger() { curl -s "$RPC" -H 'content-type: application/json' \
  -d '{"jsonrpc":"2.0","id":1,"method":"getLatestLedger"}' | python3 -c 'import json,sys; print(json.load(sys.stdin)["result"]["sequence"])'; }

trap 'say "feeds back to 1.00"; feeds "$DUSD" 100000000000000' EXIT

say "feeds at 1.00, then a guard on 500 DUSD: line at 0.97, no wait, 3% slippage, both exchanges"
feeds "$SAFE" 100000000000000; feeds "$DUSD" 100000000000000
EXP=$(( $(ledger) + 100000 ))
P="{\"watch\":\"$DUSD\",\"exit\":\"$SAFE\",\"path\":[\"$DUSD\",\"$SAFE\"],\"pools\":$POOLS,\"trigger\":\"97000000000000\",\"confirm_secs\":0,\"max_slippage_bps\":300,\"tip_bps\":10,\"cap\":\"$CAP\",\"expiration_ledger\":$EXP}"
ID=$(as "$HOLDER" "$TW" -- create_guard --owner "$H" --p "$P" | tr -d '"')
echo "guard #$ID"

say "what each exchange pays for 500 DUSD"
as "$KEEPER" "$ROUTER" --send=no -- router_get_amounts_out --amount_in $CAP --path "[\"$DUSD\",\"$SAFE\"]"
IN=$(as "$KEEPER" "$POOL" --send=no -- get_tokens | python3 -c "import json,sys; print(json.load(sys.stdin).index('$DUSD'))")
as "$KEEPER" "$POOL" --send=no -- estimate_swap --in_idx "$IN" --out_idx $((1 - IN)) --in_amount $CAP

say "the price drops to 0.95"
feeds "$DUSD" 95000000000000
as "$HOLDER" "$TW" --send=no -- preview --id "$ID" | python3 -c 'import json,sys; p=json.load(sys.stdin); print("best:", p["part_at"], p["part_out"])'
as "$KEEPER" "$TW" -- poke --id "$ID" --keeper "$K"
as "$HOLDER" "$TW" --send=no -- guard --id "$ID" | python3 -c '
import json, sys
g = json.load(sys.stdin)
assert g["state"] == "Fired", g["state"]
f = g["outcome"]["Fired"]
print("sold", int(f["amount_in"]) / 1e7, "DUSD for", int(f["amount_out"]) / 1e7, "SAFE")'
echo "E2E AQUARIUS OK"
