#!/usr/bin/env bash
# End-to-end AgentGuard demo on Stellar TESTNET (friendbot money only, never mainnet).
# Deploys a vault, funds it, gives one agent a policy, then walks through every
# decision the contract can make. Finishes by rebuilding the audit trail from chain events.
set -euo pipefail
cd "$(dirname "$0")/.."

NET=testnet
STELLAR=${STELLAR:-stellar}
OWNER=${OWNER:-ag-owner}
AGENT=${AGENT:-ag-agent}
SHOP=${SHOP:-ag-shop}
STRANGER=${STRANGER:-ag-stranger}
LOG=deployments/demo-$NET.log
mkdir -p deployments
: > "$LOG"

say() { printf '\n== %s\n' "$*" | tee -a "$LOG"; }

# 1. identities (keys live in the OS keychain via --secure-store; testnet only)
for id in "$OWNER" "$AGENT" "$SHOP" "$STRANGER"; do
  if ! $STELLAR keys address "$id" >/dev/null 2>&1; then
    $STELLAR keys generate "$id" --secure-store --network $NET >/dev/null
  fi
done
for id in "$OWNER" "$AGENT" "$SHOP"; do
  curl -s -o /dev/null "https://friendbot.stellar.org/?addr=$($STELLAR keys address "$id")" || true
done
OWNER_G=$($STELLAR keys address "$OWNER")
AGENT_G=$($STELLAR keys address "$AGENT")
SHOP_G=$($STELLAR keys address "$SHOP")
STRANGER_G=$($STELLAR keys address "$STRANGER")

xlm() { echo $(( $1 * 10000000 )); }   # whole XLM -> stroops

run() { # run <source> <fn> args... ; logs the call, its result and tx hash
  local src=$1; shift
  echo "\$ $*" >> "$LOG"
  local out
  out=$($STELLAR contract invoke --id agent-guard --network $NET --source-account "$src" --send=yes -- "$@" 2>&1) || { echo "$out" | tee -a "$LOG"; return 1; }
  echo "$out" >> "$LOG"
  local res; res=$(echo "$out" | grep -vE "^(ℹ|📅|✅|🌎|🔗|⚠)" | tail -1 || true); res=${res:-ok}
  local tx; tx=$(echo "$out" | grep -oE '[0-9a-f]{64}' | head -1 || true)
  printf '   %-10s -> %s   tx %s\n' "$1" "$res" "${tx:-?}"
}

say "build"
$STELLAR contract build >>"$LOG" 2>&1 || { echo "build failed, see $LOG"; exit 1; }

say "deploy vault (owner = $OWNER_G)"
TOKEN=$($STELLAR contract id asset --asset native --network $NET)
$STELLAR contract deploy --wasm target/wasm32v1-none/release/agent_guard.wasm \
  --source-account "$OWNER" --network $NET --alias agent-guard \
  -- --owner "$OWNER_G" --token "$TOKEN" 2>>"$LOG" | tee -a "$LOG"
CONTRACT=$($STELLAR contract alias show agent-guard --network $NET)
START=$(curl -s -X POST https://soroban-testnet.stellar.org -H 'content-type: application/json' \
  -d '{"jsonrpc":"2.0","id":1,"method":"getLatestLedger"}' | sed -E 's/.*"sequence":([0-9]+).*/\1/')
echo "   contract $CONTRACT  token(native XLM SAC) $TOKEN  start ledger $START"

say "owner funds the vault with 100 test XLM"
$STELLAR contract invoke --id "$TOKEN" --network $NET --source-account "$OWNER" --send=yes \
  -- transfer --from "$OWNER_G" --to "$CONTRACT" --amount "$(xlm 100)" >>"$LOG" 2>&1
echo "   funded"

say "owner sets the agent's policy: 10 XLM per payment, 25 XLM per day, co-sign above 5, payees = [shop]"
run "$OWNER" set_policy --agent "$AGENT_G" --policy \
  "{\"per_tx_max\":\"$(xlm 10)\",\"daily_limit\":\"$(xlm 25)\",\"cosign_above\":\"$(xlm 5)\",\"payees\":[\"$SHOP_G\"],\"frozen\":false}"

say "agent pays 3 XLM to the shop (inside policy)"
run "$AGENT" pay --agent "$AGENT_G" --to "$SHOP_G" --amount "$(xlm 3)"
say "agent tries to pay a stranger 2 XLM (not on the allow-list)"
run "$AGENT" pay --agent "$AGENT_G" --to "$STRANGER_G" --amount "$(xlm 2)"
say "agent tries 12 XLM (over the per-payment cap)"
run "$AGENT" pay --agent "$AGENT_G" --to "$SHOP_G" --amount "$(xlm 12)"
say "agent asks for 8 XLM (above co-sign threshold -> waits for the owner)"
run "$AGENT" pay --agent "$AGENT_G" --to "$SHOP_G" --amount "$(xlm 8)"
say "owner co-signs request #1"
run "$OWNER" approve --id 1
say "agent asks for 9 XLM, owner says no"
run "$AGENT" pay --agent "$AGENT_G" --to "$SHOP_G" --amount "$(xlm 9)"
run "$OWNER" reject --id 2
say "agent pays 5 + 5 XLM (21 today), then a third 5 XLM breaks the 25 XLM daily limit"
run "$AGENT" pay --agent "$AGENT_G" --to "$SHOP_G" --amount "$(xlm 5)"
run "$AGENT" pay --agent "$AGENT_G" --to "$SHOP_G" --amount "$(xlm 5)"
run "$AGENT" pay --agent "$AGENT_G" --to "$SHOP_G" --amount "$(xlm 5)"
say "owner hits the kill switch; the agent is now blocked"
run "$OWNER" set_frozen --agent "$AGENT_G" --frozen true
run "$AGENT" pay --agent "$AGENT_G" --to "$SHOP_G" --amount "$(xlm 1)"
say "owner pulls 10 XLM back out of the vault"
run "$OWNER" withdraw --amount "$(xlm 10)"

cat > deployments/$NET.json <<JSON
{
  "network": "$NET",
  "contract": "$CONTRACT",
  "token_native_xlm_sac": "$TOKEN",
  "owner": "$OWNER_G",
  "agent": "$AGENT_G",
  "payee_shop": "$SHOP_G",
  "not_allowed": "$STRANGER_G",
  "start_ledger": $START
}
JSON

say "an AI agent buys from a paid API (x402 v1 messages) through the same vault (LLM if LLM_API_KEY is set, scripted otherwise)"
(cd agent && { [ -d node_modules ] || npm install --silent --no-audit --no-fund; })
node agent/run.mjs | tee -a "$LOG"

say "rebuild the audit trail from chain events"
(cd audit && { [ -d node_modules ] || npm install --silent --no-audit --no-fund; })
node audit/audit.mjs --contract "$CONTRACT" --start-ledger "$START" --network $NET \
  --out deployments/audit-$NET.html --json deployments/events-$NET.json
echo
echo "Open deployments/audit-$NET.html, or https://stellar.expert/explorer/$NET/contract/$CONTRACT"
