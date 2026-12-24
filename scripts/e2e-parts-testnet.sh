#!/usr/bin/env bash
# A guard too big for the pool, on testnet, on Soroswap alone (no Aquarius pools): the price drops to
# $0.98 and the holder accepts only 0.1% slippage on 3,000 DUSD, more than the pool takes at that
# price. The guard sells what fits and stays armed; the keeper refills the demo pool from the faucet
# and pokes again until everything is out. Run scripts/e2e-testnet.sh first: it fills the holder.
#
# Usage: scripts/e2e-parts-testnet.sh [holder] [keeper]   (defaults: tw-holder, tw-keeper)
set -euo pipefail
cd "$(dirname "$0")/.."

NET=testnet
HOLDER=${1:-tw-holder}
KEEPER=${2:-tw-keeper}
D=deployments/testnet.json
j() { python3 -c "import json,sys; d=json.load(open('$D')); print($1)"; }
TW=$(j 'd["tripwire"]'); DUSD=$(j 'd["tokens"]["DUSD"]'); SAFE=$(j 'd["tokens"]["SAFE"]')
FEEDS=$(j '" ".join(d["feeds"])'); RPC=$(j 'd["rpc"]')
H=$(stellar keys address "$HOLDER"); K=$(stellar keys address "$KEEPER")
CAP=30000000000 # 3,000 DUSD

say() { printf '\n== %s\n' "$*"; }
as() { local who=$1; shift; stellar contract invoke --network $NET --source-account "$who" --id "$@"; }
feeds() { for F in $FEEDS; do as "$KEEPER" "$F" -- set_price --caller "$K" --asset "{\"Stellar\":\"$1\"}" --price "$2" >/dev/null; done; }
ledger() { curl -s "$RPC" -H 'content-type: application/json' \
  -d '{"jsonrpc":"2.0","id":1,"method":"getLatestLedger"}' | python3 -c 'import json,sys; print(json.load(sys.stdin)["result"]["sequence"])'; }
state() { as "$HOLDER" "$TW" --send=no -- guard --id "$ID" | python3 -c '
import json, sys
g = json.load(sys.stdin)
f = g["outcome"]["Fired"] if isinstance(g["outcome"], dict) else None
coins = lambda k: "{:,.2f}".format(int(f[k]) / 1e7)
sold = "sold " + coins("amount_in") + " DUSD for " + coins("amount_out") + " SAFE, parts: " + str(f["parts"]) if f else "sold nothing"
print(g["state"], sold)'; }

HAVE=$(as "$HOLDER" "$DUSD" --send=no -- balance --id "$H" | tr -d '"')
[ "$HAVE" -ge $CAP ] || { echo "the holder needs 3,000 DUSD and has $((HAVE / 10000000)): take more from the faucet (1,000 an hour)"; exit 1; }

trap 'say "feeds back to 1.00"; feeds "$DUSD" 100000000000000' EXIT

say "feeds at 1.00, then a guard on 3,000 DUSD: line at 0.985, no wait, 0.1% slippage"
feeds "$SAFE" 100000000000000; feeds "$DUSD" 100000000000000
EXP=$(( $(ledger) + 100000 ))
P="{\"watch\":\"$DUSD\",\"exit\":\"$SAFE\",\"path\":[\"$DUSD\",\"$SAFE\"],\"pools\":[],\"trigger\":\"98500000000000\",\"confirm_secs\":0,\"max_slippage_bps\":10,\"tip_bps\":10,\"cap\":\"$CAP\",\"expiration_ledger\":$EXP}"
ID=$(as "$HOLDER" "$TW" -- create_guard --owner "$H" --p "$P" | tr -d '"')
echo "guard #$ID: $(state)"

say "the price drops to 0.98"
feeds "$DUSD" 98000000000000
as "$KEEPER" "$TW" -- poke --id "$ID" --keeper "$K"
S=$(state); echo "$S"
case "$S" in Armed*parts*) ;; *) echo "expected a part to be sold and the guard to stay armed"; exit 1 ;; esac

say "the keeper refills the pool and sells the rest"
for _ in 1 2 3 4 5 6 7 8; do
  node keeper/keeper.mjs --tend-demo-pool
  S=$(state); echo "$S"
  case "$S" in Fired*) echo "E2E PARTS OK"; exit 0 ;; esac
done
echo "still not out"; exit 1
