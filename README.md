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
- `Pending(id)`: above the co-sign line. The owner calls `approve(id)` or `reject(id)` within 24 hours. Policy is checked again at approval time, so a freeze, a spent budget or an expired request still wins, and a request refused at that point is closed for good (event `approval_denied`).
- `Denied(reason)`: the call **does not revert**. It returns the reason (`1` frozen, `2` payee not allowed, `3` over per-payment cap, `4` over daily limit, `5` no policy for this agent, `6` request expired) and leaves an event, so blocked attempts are on the record too. A rogue agent hammering the vault shows up in the audit, it does not disappear into failed transactions.

Owner withdrawals emit `withdrawn`. The `audit/` tool rebuilds the history from Stellar RPC events alone (no database, no indexer) and writes a one-page HTML report. Public RPC keeps events for about 7 days, so for long-lived vaults run it on a schedule or point it at your own RPC with `--rpc`.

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
  V -- events: policy_set, paid, denied, cosign_requested,<br/>approved, approval_denied, rejected, freeze_set, withdrawn --> R[Stellar RPC getEvents]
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

- Contract: [`CCHRMN5KHZ6FWSKPSYAG7LNFR6DRQ7PXTLDLVX3TC4HCVUJ26BEQRSTQ`](https://stellar.expert/explorer/testnet/contract/CCHRMN5KHZ6FWSKPSYAG7LNFR6DRQ7PXTLDLVX3TC4HCVUJ26BEQRSTQ)
- Token: native XLM through its Stellar Asset Contract `CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC`
- Owner `GBVHCINCPFG6TFDGRPCC3PZABKCQOWHBCPGJGH736J3ENH2R2BO4QPQW`, agent `GBP5QVX4PIFLFBDCCN37KNC45QKNIHGSRFNMOBZLS3LVMFIVJUAITO5M`, allowed payee `GA36M4F67LYBBL7XKPNAU2GVUQZAUD4BYVGQ7CCGIAE2MJTOKL6JPK6N`
- Full addresses and start ledger: [`deployments/testnet.json`](deployments/testnet.json). Raw events: [`deployments/events-testnet.json`](deployments/events-testnet.json).

The demo run, one transaction per step:

| # | Step | Result | Tx |
|---|---|---|---|
| 1 | owner sets policy: 10 XLM/payment, 25 XLM/day, co-sign above 5, payees=[shop] | `ok` | [2ba9682617b5...](https://stellar.expert/explorer/testnet/tx/2ba9682617b51b92b3c02ade9a4729478b17a99ff25c108c724f1f93e0427648) |
| 2 | agent pays shop 3 XLM | `"Paid"` | [fa4186e0aa0e...](https://stellar.expert/explorer/testnet/tx/fa4186e0aa0e31b0e0e73f3c70e1658f1abfc2bc3f52255aace9b130eecbe253) |
| 3 | agent tries to pay a stranger 2 XLM | `{"Denied":2}` | [f085869b1306...](https://stellar.expert/explorer/testnet/tx/f085869b1306d3f64b93654e1801ce2abe8b5ff7171badb8ba45588597b72e4a) |
| 4 | agent tries 12 XLM | `{"Denied":3}` | [f70ec3f9911d...](https://stellar.expert/explorer/testnet/tx/f70ec3f9911d744f2bd1b6fda73c485bba18fa97014aba985fbcd1d80a745fee) |
| 5 | agent asks for 8 XLM | `{"Pending":1}` | [54629de9da15...](https://stellar.expert/explorer/testnet/tx/54629de9da153cf9a5816ba631e7201fe6a28e1fc618dcac15ab2cf300ae8d4c) |
| 6 | owner approves #1 | `"Paid"` | [e62f99b725d9...](https://stellar.expert/explorer/testnet/tx/e62f99b725d99aa5a4c7635704efff6b0fec1998f1711cd5aa8c2518be3b182e) |
| 7 | agent asks for 9 XLM | `{"Pending":2}` | [c0bd4a6867a0...](https://stellar.expert/explorer/testnet/tx/c0bd4a6867a039140ac45d0cde9e988a5535f1575b43eb359428d2673131ed2e) |
| 8 | owner rejects #2 | `ok` | [e65f42d9a434...](https://stellar.expert/explorer/testnet/tx/e65f42d9a434e84a6c32da25d2186a7378988953173ae95b2ce7ba88f57a7879) |
| 9 | agent pays 5 XLM | `"Paid"` | [c0b466631a06...](https://stellar.expert/explorer/testnet/tx/c0b466631a06c1de71c69a4d4ddc5bd84b2955406847efd013d5d88854e10e68) |
| 10 | agent pays 5 XLM (21 today) | `"Paid"` | [2b0718083b9c...](https://stellar.expert/explorer/testnet/tx/2b0718083b9c200aeed8c4812837c97e2d1fc8daad00077a3dbaf6066889ec9a) |
| 11 | agent tries 5 XLM more | `{"Denied":4}` | [d83ee2fab36b...](https://stellar.expert/explorer/testnet/tx/d83ee2fab36b86068f3c49859555fbe5db5edd89de3ac494c23e102a1fe37ef7) |
| 12 | owner freezes the agent | `ok` | [e54c1000ae51...](https://stellar.expert/explorer/testnet/tx/e54c1000ae51f522f4daafe3893078c91b9748768e005b9631f75cae2e75aa4a) |
| 13 | frozen agent tries 1 XLM | `{"Denied":1}` | [eca8c3d834c4...](https://stellar.expert/explorer/testnet/tx/eca8c3d834c4063ba10990de6f444608fa46cb6fa4ca6785f32f3404992915d0) |
| 14 | owner withdraws 10 XLM | `ok` | [a2ca55f88ec6...](https://stellar.expert/explorer/testnet/tx/a2ca55f88ec6c9ee0e7ab828da381ed1ff09671c67b932b1cd2239dbe2cdaf67) |

## How to run

You need Rust with the `wasm32v1-none` target, the [Stellar CLI](https://developers.stellar.org/docs/tools/cli) (v23+, tested on 30.1.0), Node 20+ and `curl`.

```sh
rustup target add wasm32v1-none
cargo test                    # 18 contract tests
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
| `approve(id) -> Outcome` | owner | re-checks policy and the 24h expiry before paying; a refusal closes the request |
| `reject(id)` | owner | |
| `withdraw(amount)` | owner | pull funds back out (event `withdrawn`) |
| `policy`, `spent_today`, `request`, `owner`, `token` | anyone | read-only views |

Storage: owner, token and the request counter live in instance storage. Policies, daily spend and requests live in persistent storage with TTL extension on use.

## What is finished and what is not

Finished and verified on testnet: the contract, its 18 unit tests, the deploy and demo script, the event-based audit tool and its tests.

Not done yet, said plainly:

- One owner per vault, fixed at deploy time, with no `set_owner` yet. The owner is just an `Address`, so you can deploy with a multisig account or a Stellar smart account (passkey) as the owner today; moving an existing vault to a new owner is not supported yet.
- No cap on how many co-sign requests an agent can open. They expire after 24 hours and each one is on the record, but a rate limit would be better.
- One token per vault. Multi-asset budgets (USDC plus XLM) would need per-token limits.
- The daily window is a fixed UTC day from ledger time, not a sliding 24 hours.
- No agent SDK wrapper yet. Agents call `pay` through the CLI or any Stellar SDK.
- The audit page labels amounts in XLM with 7 decimals, which is right for any Stellar Asset Contract token but not for custom tokens with other decimals.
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
