#!/usr/bin/env bash
# Deploys a new Tripwire contract onto the demo that is already on testnet (the two demo
# stablecoins, the three open feeds and the pools in deployments/testnet.json),
# sets the same two markets, and points deployments/testnet.json at the new contract.
# Tripwire has no upgrade function, on purpose: nobody can change the rules under a live
# guard. A fix to the contract therefore ships as a new contract.
#
# Usage: scripts/deploy-tripwire.sh [identity]     (default identity: tw-admin)
set -euo pipefail
cd "$(dirname "$0")/.."

NET=testnet
ADMIN=${1:-tw-admin}
ADMIN_ADDR=$(stellar keys address "$ADMIN")
D=deployments/testnet.json
MAX_AGE=259200   # 3 days: demo feeds are only written when someone moves them
MAX_DEV=200      # a feed more than 2% off the median is ignored
j() { python3 -c "import json; d=json.load(open('$D')); print($1)"; }
ROUTER=$(j 'd["router"]'); AQUARIUS=$(j 'd["aquarius"]'); OLD=$(j 'd["tripwire"]')
FA=$(j 'd["feeds"][0]'); FB=$(j 'd["feeds"][1]'); FC=$(j 'd["feeds"][2]')

say() { printf '\n== %s\n' "$*"; }

say "build"
stellar contract build >/dev/null

say "tripwire"
TW=$(stellar contract deploy --network $NET --source-account "$ADMIN" \
  --wasm target/wasm32v1-none/release/tripwire.wasm -- --admin "$ADMIN_ADDR" --router "$ROUTER" --aquarius "$AQUARIUS")
echo "tripwire $TW (was $OLD)"

say "markets"
for T in $(j 'd["tokens"]["DUSD"]') $(j 'd["tokens"]["SAFE"]'); do
  SRC="[{\"oracle\":\"$FA\",\"asset\":{\"Stellar\":\"$T\"}},{\"oracle\":\"$FB\",\"asset\":{\"Stellar\":\"$T\"}},{\"oracle\":\"$FC\",\"asset\":{\"Stellar\":\"$T\"}}]"
  stellar contract invoke --network $NET --source-account "$ADMIN" --id "$TW" -- \
    set_market --token "$T" --sources "$SRC" --quorum 2 --max_age $MAX_AGE --max_dev_bps $MAX_DEV >/dev/null
  echo "market $T"
done

say "write $D"
python3 - "$D" "$TW" <<'PY'
import json, sys, datetime
path, tw = sys.argv[1], sys.argv[2]
d = json.load(open(path))
d["tripwire"] = tw
d["deployedAt"] = datetime.datetime.now(datetime.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")
s = json.dumps(d, indent=2)
open(path, "w").write(s + "\n")
PY
cat "$D"
