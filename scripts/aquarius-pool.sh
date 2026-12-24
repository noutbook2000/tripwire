#!/usr/bin/env bash
# Opens a DUSD/SAFE stable pool on Aquarius (testnet), puts 100,000 of each demo coin in it and
# adds it to "pools" in deployments/testnet.json, so new guards may sell there too.
# Aquarius charges 1 testnet AQUA to open a pool; the script buys it with testnet XLM.
#
# Usage: scripts/aquarius-pool.sh [identity]     (default identity: tw-admin, the coins' admin)
set -euo pipefail
cd "$(dirname "$0")/.."

NET=testnet
ADMIN=${1:-tw-admin}
A=$(stellar keys address "$ADMIN")
D=deployments/testnet.json
UNIT=10000000
j() { python3 -c "import json; d=json.load(open('$D')); print($1)"; }
ROUTER=$(j 'd["aquarius"]'); DUSD=$(j 'd["tokens"]["DUSD"]'); SAFE=$(j 'd["tokens"]["SAFE"]')
XLM=$(stellar contract id asset --asset native --network $NET)
AQUA_ASSET=AQUA:GAHPYWLK6YRN7CVYZOO4H3VDRZ7PVF5UJGLZCSPAEIKJE2XSWF5LAGER
AQUA=$(stellar contract id asset --asset $AQUA_ASSET --network $NET)

say() { printf '\n== %s\n' "$*"; }
inv() { stellar contract invoke --network $NET --source-account "$ADMIN" --id "$@"; }
# the router knows a pair by its coins in the order of their raw addresses, not of their text
pair() { python3 - "$1" "$2" <<'PY'
import base64, json, sys
print(json.dumps(sorted(sys.argv[1:], key=lambda a: base64.b32decode(a)[1:33]), separators=(",", ":")))
PY
}
field() { python3 -c "import json,sys; d=json.load(sys.stdin); print($1)"; }

say "1 AQUA for the fee"
HAVE=$( (inv "$AQUA" --send=no -- balance --id "$A" 2>/dev/null || echo '"0"') | tr -d '"')
if [ "$HAVE" -lt $UNIT ]; then
  stellar tx new change-trust --network $NET --source-account "$ADMIN" --line $AQUA_ASSET >/dev/null
  COINS=$(pair "$XLM" "$AQUA"); BEST=0; INDEX=
  for I in $(inv "$ROUTER" --send=no -- get_pools --tokens "$COINS" | field '" ".join(d)'); do
    Q=$(inv "$ROUTER" --send=no -- estimate_swap --tokens "$COINS" --token_in "$XLM" --token_out "$AQUA" \
      --pool_index "$I" --in_amount $((10 * UNIT)) 2>/dev/null | tr -d '"' || echo 0)
    if [ "${Q:-0}" -gt "$BEST" ]; then BEST=$Q; INDEX=$I; fi
  done
  inv "$ROUTER" -- swap --user "$A" --tokens "$COINS" --token_in "$XLM" --token_out "$AQUA" \
    --pool_index "$INDEX" --in_amount $((10 * UNIT)) --out_min $((BEST * 97 / 100)) >/dev/null
fi
echo "ready"

say "the pool"
COINS=$(pair "$DUSD" "$SAFE")
POOL=$(inv "$ROUTER" -- init_stableswap_pool --user "$A" --tokens "$COINS" --fee_fraction 10 | field 'd[1]')
echo "pool $POOL"

say "100,000 of each coin"
N=$((100000 * UNIT))
for T in "$DUSD" "$SAFE"; do inv "$T" -- mint --to "$A" --amount $N >/dev/null; done
inv "$POOL" -- deposit --user "$A" --desired_amounts "[\"$N\",\"$N\"]" --min_shares 0 >/dev/null
inv "$POOL" --send=no -- get_reserves

say "write $D"
python3 - "$D" "$POOL" <<'PY'
import json, sys
path, pool = sys.argv[1:]
d = json.load(open(path))
d["pools"] = [p for p in d["pools"] if p != pool] + [pool]
open(path, "w").write(json.dumps(d, indent=2) + "\n")
PY
cat "$D"
