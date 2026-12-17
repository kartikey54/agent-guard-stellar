# AgentGuard

**A spend-policy vault for AI agents on Stellar.** You give an agent a budget, not your keys.

## Why this exists

AI agents can now pay for things on Stellar (x402, MPP, agent commands in the CLI). That is great until an agent loops, gets prompt-injected, or pays the wrong address. Today the usual answer is "give the agent a hot wallet with a small balance and hope". That is not a control. It is a loss limit.

Teams that run agents in production want the same things they want for any other automation: a hard cap, an allow-list, a human in the loop for big moves, a kill switch, and an audit trail they can show to someone else.

AgentGuard puts those rules in a Soroban contract. The owner funds one vault. Each agent signs its own payment requests with its own key. The contract decides, every time, and writes the decision on chain.

**Who it is for:** teams and solo builders running AI agents that spend money (API credits, data purchases, x402 calls, payouts), and the platform or security people who have to sign off on that.

## What it does

For each agent, the owner sets a policy:

| Rule | What it means |
|---|---|
| `per_tx_max` | Largest single payment the agent may make |
| `daily_limit` | Total the agent may spend per UTC day (ledger time) |
| `cosign_above` | Payments above this wait for the owner to approve or reject |
| `payees` | Allow-list. Anything else is refused |
| `frozen` | Kill switch. Blocks new payments and pending approvals |

Every call ends in one of three outcomes, and each one emits an event:

- `Paid`: the vault paid the payee.
- `Pending(id)`: above the co-sign line. The owner calls `approve(id)` or `reject(id)`. Policy is checked again at approval time, so a freeze or a spent budget still wins.
- `Denied(reason)`: the call **does not revert**. It returns the reason (`1` frozen, `2` payee not allowed, `3` over per-payment cap, `4` over daily limit) and leaves an event, so blocked attempts are on the record too. A rogue agent hammering the vault shows up in the audit, it does not disappear into failed transactions.

The `audit/` tool rebuilds the full history from Stellar RPC events alone (no database, no indexer) and writes a one-page HTML report.

![Audit page rebuilt from testnet events](docs/audit-page.png)

## Architecture

```mermaid
flowchart LR
  O[Owner<br/>human key] -- fund / set_policy / approve / reject / set_frozen --> V
  A[AI agent<br/>own key] -- pay(agent, to, amount) --> V
  subgraph Soroban
    V[AgentGuard vault<br/>policy per agent<br/>daily spend<br/>pending requests]
    T[Token SAC<br/>native XLM on testnet]
  end
  V -- transfer when allowed --> T --> P[Allowed payee]
  V -- events: policy_set, paid, denied,<br/>cosign_requested, approved, rejected, freeze_set --> R[Stellar RPC getEvents]
  R --> AU[audit/audit.mjs] --> H[audit.html]
```

```mermaid
sequenceDiagram
  participant Agent
  participant Vault as AgentGuard
  participant Owner
  Agent->>Vault: pay(shop, 8 XLM)
  Vault-->>Agent: Pending(1)  (above co-sign line)
  Owner->>Vault: approve(1)
  Vault->>Vault: re-check frozen, payee, caps, daily budget
  Vault-->>Owner: Paid (event: approved)
```

## Live on Stellar testnet

- Contract: [`CDTZQNYOCRTX4NJ4UTPJWOW467KURHJAYRHXHEPNP67DHFL5GRMUG7KD`](https://stellar.expert/explorer/testnet/contract/CDTZQNYOCRTX4NJ4UTPJWOW467KURHJAYRHXHEPNP67DHFL5GRMUG7KD)
- Token: native XLM through its Stellar Asset Contract `CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC`
- Owner `GBVHCINCPFG6TFDGRPCC3PZABKCQOWHBCPGJGH736J3ENH2R2BO4QPQW`, agent `GBP5QVX4PIFLFBDCCN37KNC45QKNIHGSRFNMOBZLS3LVMFIVJUAITO5M`, allowed payee `GA36M4F67LYBBL7XKPNAU2GVUQZAUD4BYVGQ7CCGIAE2MJTOKL6JPK6N`
- Full addresses and start ledger: [`deployments/testnet.json`](deployments/testnet.json). Raw events: [`deployments/events-testnet.json`](deployments/events-testnet.json).

The demo run, one transaction per step:

| # | Step | Result | Tx |
|---|---|---|---|
| 1 | owner sets policy: 10 XLM/payment, 25 XLM/day, co-sign above 5, payees=[shop] | `ok` | [675c0ba2b82d...](https://stellar.expert/explorer/testnet/tx/675c0ba2b82d52933c96a163cdb686378347d2d0020f9d0997b40fdab53c52b6) |
| 2 | agent pays shop 3 XLM | `"Paid"` | [e929d9f194cf...](https://stellar.expert/explorer/testnet/tx/e929d9f194cf16e17663f704f29982892ec556013ba28d6243b84cc1e097c3de) |
| 3 | agent tries to pay a stranger 2 XLM | `{"Denied":2}` | [82b2c604f382...](https://stellar.expert/explorer/testnet/tx/82b2c604f38280999933820ef0bca78844620fdf2e0d6d747084c55dd9fd3ad1) |
| 4 | agent tries 12 XLM | `{"Denied":3}` | [8247109ad7e9...](https://stellar.expert/explorer/testnet/tx/8247109ad7e91e7c3978d1a87a00a910409060869e368b4c45d3491b237da0fc) |
| 5 | agent asks for 8 XLM | `{"Pending":1}` | [7b87f58cf01f...](https://stellar.expert/explorer/testnet/tx/7b87f58cf01fd6bd1d23517d25c97d201da9399bbdd6a1f0703e8594225b15a7) |
| 6 | owner approves #1 | `"Paid"` | [c7b547947607...](https://stellar.expert/explorer/testnet/tx/c7b547947607d57675a34f6544bdb85a202ed1a08d736b3a0e1bba55b1e968a9) |
| 7 | agent asks for 9 XLM | `{"Pending":2}` | [ae1d772b06f5...](https://stellar.expert/explorer/testnet/tx/ae1d772b06f5a31b528afd6415a9af652e599821646877d0e216a120eca809b0) |
| 8 | owner rejects #2 | `ok` | [3e896fade739...](https://stellar.expert/explorer/testnet/tx/3e896fade739461d24d0b085aa25283e0e394189a70eb3848a504ef20f5ce4d3) |
| 9 | agent pays 5 XLM | `"Paid"` | [e48d21147a52...](https://stellar.expert/explorer/testnet/tx/e48d21147a526d6ab8f18c67787294012812f548058fade788e76e6c43a6c3be) |
| 10 | agent pays 5 XLM (21 today) | `"Paid"` | [a69b59cf2e98...](https://stellar.expert/explorer/testnet/tx/a69b59cf2e983952e97c949002a5f504c6cd0f85530909b6e186ad1904b69397) |
| 11 | agent tries 5 XLM more | `{"Denied":4}` | [7a7f8e8e82fe...](https://stellar.expert/explorer/testnet/tx/7a7f8e8e82fec83001980d55295902a76eaa8238cf402d074997fac63f83034b) |
| 12 | owner freezes the agent | `ok` | [53520e380817...](https://stellar.expert/explorer/testnet/tx/53520e380817a705f321e9818b511816700b94a1b5583881f22e0ff047b79b9a) |
| 13 | frozen agent tries 1 XLM | `{"Denied":1}` | [1a21a30f143b...](https://stellar.expert/explorer/testnet/tx/1a21a30f143b612347c969bbbbd8cb388a7f0736cae93e72c3b8444bbea857a5) |

## How to run

You need Rust with the `wasm32v1-none` target, the [Stellar CLI](https://developers.stellar.org/docs/tools/cli) (v23+, tested on 30.1.0), Node 20+ and `curl`.

```sh
rustup target add wasm32v1-none
cargo test                    # 13 contract tests
(cd audit && npm install && npm test)   # audit tool tests
./scripts/demo.sh             # the one command: deploy to testnet, run every decision, build the audit page
```

`demo.sh` creates four testnet identities if they do not exist (`ag-owner`, `ag-agent`, `ag-shop`, `ag-stranger`), funds them with friendbot, deploys a fresh vault, runs the scenario above and writes `deployments/audit-testnet.html`. Keys are stored with `--secure-store` (the OS keychain). No environment variables, no secrets in the repo. Testnet only.

To audit any vault you already have:

```sh
cd audit && node audit.mjs --contract <C...> --start-ledger <N> --out audit.html
```

## Contract interface

| Function | Who signs | Notes |
|---|---|---|
| `__constructor(owner, token)` | deployer | one owner, one payout token per vault |
| `set_policy(agent, policy)` | owner | rejects nonsense (zero caps, per-payment cap above daily cap) |
| `set_frozen(agent, frozen)` | owner | kill switch |
| `pay(agent, to, amount) -> Outcome` | agent | `Paid`, `Pending(id)` or `Denied(reason)` |
| `approve(id) -> Outcome` | owner | re-checks policy before paying |
| `reject(id)` | owner | |
| `withdraw(amount)` | owner | pull funds back out |
| `policy`, `spent_today`, `request`, `owner`, `token` | anyone | read-only views |

Storage: owner, token and the request counter live in instance storage. Policies, daily spend and requests live in persistent storage with TTL extension on use.

## What is finished and what is not

Finished and verified on testnet: the contract, its 13 unit tests, the deploy and demo script, the event-based audit tool and its tests.

Not done yet, said plainly:

- One owner key per vault. A real deployment would make the owner a multisig or a Stellar smart account (passkey), which works without contract changes since the owner is just an `Address`.
- One token per vault. Multi-asset budgets (USDC plus XLM) would need per-token limits.
- The daily window is a fixed UTC day from ledger time, not a sliding 24 hours.
- No agent SDK wrapper yet. Agents call `pay` through the CLI or any Stellar SDK.
- Not audited. Do not put real money in it.

## Repo layout

```
contracts/agent-guard/src/lib.rs   the vault
contracts/agent-guard/src/test.rs  unit tests
scripts/demo.sh                    testnet end-to-end demo
audit/                             audit tool (Node, @stellar/stellar-sdk)
deployments/                       testnet contract id, events, demo log, audit page
```

## License

MIT
