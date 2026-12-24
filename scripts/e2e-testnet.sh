#!/usr/bin/env bash
# End-to-end run on testnet against deployments/testnet.json and the real Soroswap pool:
# a holder takes DUSD from the faucet and creates a guard; two of the three feeds drop to
# $0.93; a keeper pokes (armed), waits out the confirmation window, pokes again (fired).
# Then the holder draws a second guard and cancels it, and the allowance goes back to zero.
#
# Usage: scripts/e2e-testnet.sh [holder] [keeper]   (defaults: tw-holder, tw-keeper)
set -euo pipefail
cd "$(dirname "$0")/.."

NET=testnet
HOLDER=${1:-tw-holder}
KEEPER=${2:-tw-keeper}
D=deployments/testnet.json
j() { python3 -c "import json,sys; d=json.load(open('$D')); print($1)"; }
TW=$(j 'd["tripwire"]'); DUSD=$(j 'd["tokens"]["DUSD"]'); SAFE=$(j 'd["tokens"]["SAFE"]')
FA=$(j 'd["feeds"][0]'); FB=$(j 'd["feeds"][1]'); FC=$(j 'd["feeds"][2]')
RPC=$(j 'd["rpc"]')
H=$(stellar keys address "$HOLDER"); K=$(stellar keys address "$KEEPER")
CONFIRM=30

say() { printf '\n== %s\n' "$*"; }
as() { local who=$1; shift; stellar contract invoke --network $NET --source-account "$who" --id "$@"; }
bal() { as "$HOLDER" "$1" --send=no -- balance --id "$2" | tr -d '"'; }
setp() { as "$KEEPER" "$1" -- set_price --caller "$K" --asset "{\"Stellar\":\"$2\"}" --price "$3" >/dev/null; }
ledger() { curl -s "$RPC" -H 'content-type: application/json' \
  -d '{"jsonrpc":"2.0","id":1,"method":"getLatestLedger"}' | python3 -c 'import json,sys; print(json.load(sys.stdin)["result"]["sequence"])'; }

# the feeds are shared: whatever happens below, don't leave them crashed
trap 'for F in $FA $FB $FC; do setp $F $DUSD 100000000000000 || true; done' ERR INT

say "reset feeds to 1.00"
for F in $FA $FB $FC; do setp $F $DUSD 100000000000000; setp $F $SAFE 100000000000000; done

say "holder takes 1000 DUSD from the faucet"
as "$HOLDER" $DUSD -- faucet --to "$H" >/dev/null || echo "(faucet cooldown, using the existing balance)"
echo "DUSD $(bal $DUSD $H)  SAFE $(bal $SAFE $H)"

say "holder creates a guard: fire below 0.97, confirm ${CONFIRM}s, max 3% slippage, 0.1% tip, cap 500"
EXP=$(( $(ledger) + 100000 ))
P="{\"watch\":\"$DUSD\",\"exit\":\"$SAFE\",\"path\":[\"$DUSD\",\"$SAFE\"],\"pools\":[],\"trigger\":\"97000000000000\",\"confirm_secs\":$CONFIRM,\"max_slippage_bps\":300,\"tip_bps\":10,\"cap\":\"5000000000\",\"expiration_ledger\":$EXP}"
ID=$(as "$HOLDER" $TW -- create_guard --owner "$H" --p "$P" | tr -d '"')
echo "guard #$ID"
as "$HOLDER" $TW --send=no -- guard --id "$ID" | python3 -c 'import json,sys; g=json.load(sys.stdin); print("state", g["state"], "cap", g["cap"])'

say "poke while healthy"
as "$KEEPER" $TW -- poke --id "$ID" --keeper "$K"

say "one rogue feed says 0.40: the median ignores it"
setp $FC $DUSD 40000000000000
as "$KEEPER" $TW -- poke --id "$ID" --keeper "$K"

say "two feeds drop to 0.93"
setp $FA $DUSD 93000000000000; setp $FB $DUSD 93000000000000; setp $FC $DUSD 100000000000000
as "$KEEPER" $TW -- poke --id "$ID" --keeper "$K"

say "too early to fire"
as "$KEEPER" $TW -- poke --id "$ID" --keeper "$K"

say "wait ${CONFIRM}s"
sleep $((CONFIRM + 6))
setp $FA $DUSD 93000000000000; setp $FB $DUSD 93000000000000
as "$HOLDER" $TW --send=no -- preview --id "$ID" | python3 -c 'import json,sys; p=json.load(sys.stdin); print({k:p[k] for k in ("amount_in","fair_out","min_out","quote_out","part_in","part_out","fires_in")})'

say "fire"
as "$KEEPER" $TW -- poke --id "$ID" --keeper "$K"
as "$HOLDER" $TW --send=no -- guard --id "$ID" | python3 -c 'import json,sys; g=json.load(sys.stdin); print("state", g["state"]); print("outcome", g["outcome"])'
echo "holder: DUSD $(bal $DUSD $H)  SAFE $(bal $SAFE $H)"
echo "keeper: SAFE $(bal $SAFE $K)"

say "reset feeds to 1.00"
for F in $FA $FB $FC; do setp $F $DUSD 100000000000000; done

say "holder draws a second guard on the rest, then cancels it"
P2=${P/\"cap\":\"5000000000\"/\"cap\":\"2000000000\"}
ID2=$(as "$HOLDER" $TW -- create_guard --owner "$H" --p "$P2" | tr -d '"')
echo "guard #$ID2, allowance $(as "$HOLDER" $DUSD --send=no -- allowance --from "$H" --spender "$TW" | tr -d '"')"
as "$HOLDER" $TW -- cancel_guard --id "$ID2"
as "$HOLDER" $TW --send=no -- guard --id "$ID2" | python3 -c 'import json,sys; print("state", json.load(sys.stdin)["state"])'
A=$(as "$HOLDER" $DUSD --send=no -- allowance --from "$H" --spender "$TW" | tr -d '"')
echo "allowance after cancel: $A"
[ "$A" = "0" ] || { echo "allowance not revoked"; exit 1; }
echo "E2E OK"
