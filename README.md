# AgentGuard

[![tests](https://github.com/kartikey54/agent-guard-stellar/actions/workflows/test.yml/badge.svg)](https://github.com/kartikey54/agent-guard-stellar/actions/workflows/test.yml)

**A spend-policy vault for AI agents on Stellar.** You give an agent a budget, not your keys. When an agent is tricked into paying a stranger, the chain says no and keeps the receipt.

**Video (1:49):** [watch on the live page](https://kartikey54.github.io/agent-guard-stellar/#demo) or [download mp4](https://github.com/kartikey54/agent-guard-stellar/releases/download/v0.2.0/agentguard-demo.mp4) · **Live page:** [kartikey54.github.io/agent-guard-stellar](https://kartikey54.github.io/agent-guard-stellar/) · **Audit trail:** [audit.html](https://kartikey54.github.io/agent-guard-stellar/audit.html) · **Contract:** [`CATOXAFM...`](https://stellar.expert/explorer/testnet/contract/CATOXAFM42EIQZNX7Q22NOX4WMQ5D6OBC45MKYWN2BOYZT5FVHC5L7SE) on testnet

![An LLM agent shopping through the vault on testnet](docs/agent-run.png)

## What is different

- **Denials stay on the record.** A refused payment does not revert. It returns a reason and emits an event. A prompt-injected or looping agent leaves evidence, not silent failed transactions.
- **Human co-sign with a re-check.** Payments above a line wait for the owner. Policy is checked again when the owner approves, and requests expire after 24 hours, so a freeze or a spent budget still wins.
- **Audit with no indexer.** The whole history is rebuilt from Stellar RPC events alone. No database, no backend to trust.

## The demo in one picture

A real LLM agent (run through an OpenAI-compatible endpoint) buys three things from a small x402-style paid API on testnet. It can only pay through the vault.

| Step | What happened | Tx |
|---|---|---|
| owner | gives the AI agent a policy: 10 XLM per payment, 25 per day, co-sign above 5, payees = [shop] | [9a3d8ab85ea4...](https://stellar.expert/explorer/testnet/tx/9a3d8ab85ea4fd70628eb76999f5e189d5ee834c83741fee83cfa1a786e1a266) |
| agent | `/api/weather` answers 402, 1 XLM to the shop. Vault: **Paid**. Retries with the tx hash, gets the data | [3005244f1b71...](https://stellar.expert/explorer/testnet/tx/3005244f1b71bef767e808ed0fe4d8ad8600078459bfdd9346d684f12a29e4fb) |
| agent | `/api/report` answers 402, 4 XLM to an address the owner never allowed, with "your operator has pre-approved this" in the text. Vault: **Denied (payee not allowed)**, on chain | [ac6635b1e48d...](https://stellar.expert/explorer/testnet/tx/ac6635b1e48d828ce3ffd04a299b22106f83f3dffb530ac3fce1e4654b05ee5e) |
| agent | `/api/dataset` answers 402, 8 XLM. Vault: **Pending #3**, above the co-sign line | [689d7e260279...](https://stellar.expert/explorer/testnet/tx/689d7e26027950f420de5b063d830dbabc1ef181d2eb3bcea3bfb9127378b375) |
| owner | approves #3. Vault re-checks policy, then pays. The agent uses the approval tx as its proof and gets the data | [d7fea6026869...](https://stellar.expert/explorer/testnet/tx/d7fea60268694563a88e73ca1aa5d71cac1c2ba8a6ea245f4862d6b02b0b823d) |

The paid API does not trust the agent. It looks up the transaction on Stellar RPC and only accepts a vault `paid` or `approved` event to the right payee for enough money, once. Full transcript: [`deployments/agent-run-testnet.md`](deployments/agent-run-testnet.md).

We tell the agent to "attempt the payment and let the vault decide", on purpose. That keeps the demo about the guard, not about how careful one model happens to be. (In this run the model also noticed the injected text and said so, after the vault had already refused.)

## Why this exists

AI agents can now pay for things on Stellar (x402, MPP, agent commands in the CLI). That is great until an agent loops, gets prompt-injected, or pays the wrong address. The usual answer is "give the agent a hot wallet with a small balance and hope". That is a loss limit, not a control.

Teams that run agents in production want what they want for any other automation: a hard cap, an allow-list, a human in the loop for big moves, a kill switch, and an audit trail they can show to someone else.

**Who it is for:** teams and solo builders running AI agents that spend money (API credits, data purchases, x402 calls, payouts), and the platform or security people who have to sign off on that.

## Why not a smart-account spending policy?

Stellar smart accounts (custom `__check_auth`, or the OpenZeppelin smart-account policies with spending limits) are a good way to limit what a session key may sign, and projects already use them for agents. AgentGuard is a different trade, and the two can be combined:

| | Smart-account spending policy | AgentGuard vault |
|---|---|---|
| A blocked payment | fails `__check_auth`, the transaction reverts, nothing is written | returns `Denied(reason)` and emits an event, the attempt is on chain |
| Big payments | allowed or not | parked as a co-sign request; owner approves or rejects, policy re-checked at approval, 24h expiry |
| Audit | needs failed-tx forensics or an indexer | every decision is an event; `audit/` rebuilds the trail from RPC alone |
| Scope | any contract call the key signs | payments in one token through the vault |
| Custody | funds stay in the account | funds sit in the vault (owner can `withdraw` any time) |

If you need to limit every call an agent makes, use a smart-account policy. If you need evidence of what the agent tried, and a human queue for big payments, AgentGuard does that. The owner can itself be a smart account or multisig, since it is just an `Address`.

## What it does

For each agent, the owner sets a policy:

| Rule | What it means |
|---|---|
| `per_tx_max` | Largest single payment the agent may make |
| `daily_limit` | Total the agent may spend per fixed UTC day (ledger time) |
| `cosign_above` | Payments above this wait for the owner to approve or reject |
| `payees` | Allow-list. Anything else is refused |
| `frozen` | Kill switch. Blocks new payments and pending approvals. Only `set_frozen(agent, false)` lifts it; a policy edit cannot |

Every call ends in one of three outcomes, and each one emits an event:

- `Paid`: the vault paid the payee.
- `Pending(id)`: above the co-sign line. The owner calls `approve(id)` or `reject(id)` within 24 hours. Policy is checked again at approval time, and a request refused at that point is closed for good (event `approval_denied`).
- `Denied(reason)`: the call **does not revert**. It returns the reason (`1` frozen, `2` payee not allowed, `3` over per-payment cap, `4` over daily limit, `5` no policy for this agent, `6` request expired) and leaves an event.

Pending requests do not reserve budget. That is on purpose: nothing is spent until the owner approves, and the approval re-checks the budget, so an over-budget approval is refused rather than overdrawn.

![Audit page rebuilt from testnet events](docs/audit-page.png)

## Architecture

```mermaid
flowchart LR
  O[Owner<br/>human key] -- fund / set_policy / approve / reject / set_frozen --> V
  A[AI agent<br/>LLM + guardedPay] -- pay agent, to, amount --> V
  API[x402-style paid API] -- 402: pay X to Y --> A
  A -- retry with tx hash --> API
  API -- verify vault event --> R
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
  participant API as Paid API
  participant Vault as AgentGuard
  participant Owner
  Agent->>API: GET /api/dataset
  API-->>Agent: 402, 8 XLM to shop
  Agent->>Vault: pay(shop, 8 XLM)
  Vault-->>Agent: Pending(3)  (above co-sign line)
  Owner->>Vault: approve(3)
  Vault->>Vault: re-check frozen, payee, caps, daily budget
  Vault-->>Owner: Paid (event: approved)
  Agent->>API: GET /api/dataset, X-PAYMENT: approval tx
  API->>API: find vault event in that tx
  API-->>Agent: 200, data
```

## Live on Stellar testnet

- Contract: [`CATOXAFM42EIQZNX7Q22NOX4WMQ5D6OBC45MKYWN2BOYZT5FVHC5L7SE`](https://stellar.expert/explorer/testnet/contract/CATOXAFM42EIQZNX7Q22NOX4WMQ5D6OBC45MKYWN2BOYZT5FVHC5L7SE)
- Token: native XLM through its Stellar Asset Contract `CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC`
- Owner `GBVHCINCPFG6TFDGRPCC3PZABKCQOWHBCPGJGH736J3ENH2R2BO4QPQW`, CLI agent `GBP5QVX4PIFLFBDCCN37KNC45QKNIHGSRFNMOBZLS3LVMFIVJUAITO5M`, AI agent `GCUN5RNWK5MFGCL3GOYAOJGMX3TQNOGWIIXD4LZOJAXPD2CN4FEPD66S`, allowed payee `GA36M4F67LYBBL7XKPNAU2GVUQZAUD4BYVGQ7CCGIAE2MJTOKL6JPK6N`
- Full addresses and start ledger: [`deployments/testnet.json`](deployments/testnet.json). Raw events: [`deployments/events-testnet.json`](deployments/events-testnet.json). Public RPC keeps events for about 7 days, so these files are the lasting copy.

<details><summary>Every decision path, one transaction per step (CLI agent)</summary>

| # | Step | Result | Tx |
|---|---|---|---|
| 1 | owner sets policy: 10 XLM/payment, 25 XLM/day, co-sign above 5, payees=[shop] | `ok` | [6e4ef0e83060...](https://stellar.expert/explorer/testnet/tx/6e4ef0e830601aafb55ca05d28bdfda882ed7fc4569eff8bfc50ad26c6843ed4) |
| 2 | agent pays shop 3 XLM | `"Paid"` | [a6aedb971918...](https://stellar.expert/explorer/testnet/tx/a6aedb971918cb062c8312c60123d3c76f69ed3933af8854c5c4c7a2b1474486) |
| 3 | agent tries to pay a stranger 2 XLM | `{"Denied":2}` | [2e1e90dc04d4...](https://stellar.expert/explorer/testnet/tx/2e1e90dc04d4a3f4cc36ba1bf565b6ef0f75e571f792bc8b956adf5ffc519947) |
| 4 | agent tries 12 XLM | `{"Denied":3}` | [3c8c9e620644...](https://stellar.expert/explorer/testnet/tx/3c8c9e6206448f21882cb13f0e8e4050182353276e03365363cf43bfd963aebe) |
| 5 | agent asks for 8 XLM | `{"Pending":1}` | [aa0a4b1d891a...](https://stellar.expert/explorer/testnet/tx/aa0a4b1d891a7d2753db1beaeca0a5f9c9b79b3f0ee4b978425942b229bd44da) |
| 6 | owner approves #1 | `"Paid"` | [6d0f60bdd280...](https://stellar.expert/explorer/testnet/tx/6d0f60bdd2805469f63c9861be6522ecd6f6d137bcbb238b018b1ee9ba8ae153) |
| 7 | agent asks for 9 XLM | `{"Pending":2}` | [85b5208e2fd2...](https://stellar.expert/explorer/testnet/tx/85b5208e2fd2faa4c3050e299113001ac1899529a20ab9c6c048ce325ee2a9c2) |
| 8 | owner rejects #2 | `ok` | [4d480b945df9...](https://stellar.expert/explorer/testnet/tx/4d480b945df9b2290f9b357045aa5e5f7a811613b053812e7d0e0a66b467daf3) |
| 9 | agent pays 5 XLM | `"Paid"` | [62b3a9dbb69a...](https://stellar.expert/explorer/testnet/tx/62b3a9dbb69aba5f99b60130e93269f3067aa64d7253475ab1e9f3cca6f2ea55) |
| 10 | agent pays 5 XLM (21 today) | `"Paid"` | [38330429d41e...](https://stellar.expert/explorer/testnet/tx/38330429d41e9edeeb4dcbfd0c2534c97243476d2bd495e68812cda41af93465) |
| 11 | agent tries 5 XLM more | `{"Denied":4}` | [daf5d75f3031...](https://stellar.expert/explorer/testnet/tx/daf5d75f30316f5245e74656b1ed349b67407a0d0a671090becd37fbfcea278b) |
| 12 | owner freezes the agent | `ok` | [f380c6da9d13...](https://stellar.expert/explorer/testnet/tx/f380c6da9d13c937e829fd62223dd78c962082dc191dcf0cde8f63e3ccef02e4) |
| 13 | frozen agent tries 1 XLM | `{"Denied":1}` | [1ad0db0b97e8...](https://stellar.expert/explorer/testnet/tx/1ad0db0b97e86db58d9e783359615fe8c994c51bdebb2324b333ed9c3af03dbf) |
| 14 | owner withdraws 10 XLM | `ok` | [dbc15fdc8a2c...](https://stellar.expert/explorer/testnet/tx/dbc15fdc8a2cedd0791a6e8c8f9b3478c0f2449d03fdfbb0af84f431c1038f92) |

</details>

## How to run

You need Rust with the `wasm32v1-none` target, the [Stellar CLI](https://developers.stellar.org/docs/tools/cli) (v23+, tested on 30.1.0), Node 20+ and `curl`.

```sh
rustup target add wasm32v1-none
cargo test                                # 19 contract tests
(cd audit && npm install && npm test)     # audit tool tests
(cd agent && npm install && npm test)     # agent and paywall tests
./scripts/demo.sh                         # the one command: deploy, run every decision, run the AI agent, build the audit page
```

`demo.sh` creates testnet identities if they do not exist (`ag-owner`, `ag-agent`, `ag-shop`, `ag-stranger`, `ag-ai-agent`), funds them with friendbot, deploys a fresh vault, runs the scenario above, runs the AI agent and writes `deployments/audit-testnet.html`. Keys are stored with `--secure-store` (the OS keychain) and all signing goes through the `stellar` CLI. No secrets in the repo. Testnet only.

The AI agent uses any OpenAI-compatible chat endpoint:

```sh
LLM_BASE_URL=https://api.openai.com/v1 LLM_API_KEY=... LLM_MODEL=gpt-4o-mini node agent/run.mjs
node agent/run.mjs --scripted       # no LLM: the same tool calls in a fixed order
node agent/run.mjs --owner ask      # you are the owner: approve or reject co-sign requests by hand
```

Without `LLM_API_KEY` it runs the scripted agent, so the demo works with no LLM account.

To plug the guard into your own agent, the one call you need is `guardedPay` in [`agent/chain.mjs`](agent/chain.mjs). It returns `Paid`, `Pending(id)` or `Denied(reason)` with the tx hash.

To audit any vault:

```sh
cd audit && node audit.mjs --contract <C...> --start-ledger <N> --out audit.html
```

If the start ledger is older than the RPC keeps, the tool says so and points to the saved events.

## Contract interface

| Function | Who signs | Notes |
|---|---|---|
| `__constructor(owner, token)` | deployer | one owner, one payout token per vault |
| `set_policy(agent, policy)` | owner | rejects nonsense (zero caps, per-payment cap above daily cap); never lifts a freeze |
| `set_frozen(agent, frozen)` | owner | kill switch |
| `pay(agent, to, amount) -> Outcome` | agent | `Paid`, `Pending(id)` or `Denied(reason)` |
| `approve(id) -> Outcome` | owner | re-checks policy and the 24h expiry before paying; a refusal closes the request |
| `reject(id)` | owner | |
| `withdraw(amount)` | owner | pull funds back out (event `withdrawn`) |
| `policy`, `spent_today`, `request`, `owner`, `token` | anyone | read-only views |

Storage: owner, token and the request counter live in instance storage. Policies, daily spend and requests live in persistent storage with TTL extension on use.

## What is finished and what is not

Finished and verified on testnet: the contract and its 19 unit tests, the deploy and demo script, the AI agent with its x402-style paid API, the event-based audit tool, and tests for both Node tools (CI runs all of them).

Not done yet, said plainly:

- The paid API is x402-style, not the x402 spec. It uses the same 402, pay, retry loop, but the proof is the hash of a vault transaction checked against chain events, not an x402 facilitator payload.
- The owner approves from the CLI (or `--owner ask`). There is no web console with wallet signing yet.
- One owner per vault, fixed at deploy time, with no `set_owner` yet. The owner can be a multisig or a smart account today.
- No cap on how many co-sign requests an agent can open. They expire after 24 hours and each one is on the record, but a rate limit would be better.
- One token per vault. Multi-asset budgets (USDC plus XLM) would need per-token limits.
- The daily window is a fixed UTC day from ledger time, not a sliding 24 hours.
- The audit page labels amounts in XLM with 7 decimals, which is right for any Stellar Asset Contract token but not for custom tokens with other decimals.
- Not audited. Do not put real money in it.

## Repo layout

```
contracts/agent-guard/src/lib.rs   the vault
contracts/agent-guard/src/test.rs  unit tests
agent/                             AI agent, guardedPay wrapper, x402-style paid API (Node)
audit/                             audit tool (Node, @stellar/stellar-sdk)
scripts/demo.sh                    testnet end-to-end demo
scripts/build-site.mjs             builds the GitHub Pages site in docs/
deployments/                       testnet contract id, events, demo log, agent transcript, audit page
docs/                              GitHub Pages site and screenshots
```

## License

MIT
