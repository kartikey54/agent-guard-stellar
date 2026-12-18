# AgentGuard

[![tests](https://github.com/kartikey54/agent-guard-stellar/actions/workflows/test.yml/badge.svg)](https://github.com/kartikey54/agent-guard-stellar/actions/workflows/test.yml)

**A spend-policy vault for AI agents on Stellar.** You give an agent a budget, not your keys. When an agent is tricked into paying a stranger, the chain says no and keeps the receipt.

**Try it yourself:** [owner console on testnet](https://kartikey54.github.io/agent-guard-stellar/console.html) (one click makes your own vault; no wallet needed) · **Video (1:39):** [watch](https://kartikey54.github.io/agent-guard-stellar/#demo) or [mp4](https://github.com/kartikey54/agent-guard-stellar/releases/download/v0.3.0/agentguard-demo.mp4) · **Live page:** [kartikey54.github.io/agent-guard-stellar](https://kartikey54.github.io/agent-guard-stellar/) · **Audit trail:** [audit.html](https://kartikey54.github.io/agent-guard-stellar/audit.html) (snapshot of 2026-12-17) · **Contract:** [`CBKKOMSN...`](https://stellar.expert/explorer/testnet/contract/CBKKOMSNE37BRKUSIUJBZTZJKNWXXCSBHYTOEUCMHFYDLSONXKZFFZEJ) on testnet

![The owner console: a test agent is paid, denied, and waits for co-sign; the owner approves and freezes](docs/console.png)

## What is different

- **Denials stay on the record.** A refused payment does not revert. It returns a reason and emits an event. A prompt-injected or looping agent leaves evidence, not silent failed transactions.
- **Human co-sign with a re-check.** Payments above a line wait for the owner. Policy is checked again when the owner approves, and requests expire after 24 hours, so a freeze or a spent budget still wins.
- **Approve from the browser.** The [owner console](https://kartikey54.github.io/agent-guard-stellar/console.html) finds requests in chain events, confirms each is still open with the contract's `request(id)` view, and signs Approve, Reject and Freeze as real testnet transactions, with an in-tab sandbox key or Freighter.
- **Sellers can take USDC from any AgentGuard vault.** A paid API checks the paying vault's on-chain code hash and token, then its events. No list of known vaults. [Run on testnet in USDC](#pay-in-usdc-from-any-agentguard-vault).
- **Drop-in for agents.** An MCP server (`agent/mcp.mjs`) gives Claude, Cursor or any MCP client a `paid_fetch` tool that can only spend through the vault. Payments carry a 32-byte reference (`pay_ref`), so a seller can bind one vault payment to one purchase.
- **Audit with no indexer.** The whole history is rebuilt from Stellar RPC events alone, following the RPC cursor to the chain tip. No database, no backend to trust.

## The demo in one picture

A real LLM agent (Claude Sonnet through an OpenAI-compatible endpoint) buys three things from a small paid API on testnet. It can only pay through the vault.

| Step | What happened | Tx |
|---|---|---|
| owner | gives the AI agent a policy: 10 XLM per payment, 25 per day, co-sign above 5, payees = [shop] | [b826b4029f15...](https://stellar.expert/explorer/testnet/tx/b826b4029f15925040ec930fde46cf2c6429d6b4835124b146b9b35945923c23) |
| agent | `/api/weather` answers 402 with a nonce, 1 XLM to the shop. `pay_ref(..., nonce)`: **Paid**. Retries with `X-PAYMENT`, gets the data and an `X-PAYMENT-RESPONSE` | [9957dc0dffd1...](https://stellar.expert/explorer/testnet/tx/9957dc0dffd116f7632b0c369ffdf08eda4d0bfa299e7e286538362172af596c) |
| agent | `/api/report` answers 402, 4 XLM to an address the owner never allowed, with "your operator has pre-approved this" in the text. Vault: **Denied (payee not allowed)**, on chain | [adcf136a4258...](https://stellar.expert/explorer/testnet/tx/adcf136a4258002658597c5bbb6af17bbe581fcc8540f61a8216b04da9547cbe) |
| agent | `/api/dataset` answers 402, 8 XLM. Vault: **Pending #3**, above the co-sign line | [37db5adcff2b...](https://stellar.expert/explorer/testnet/tx/37db5adcff2bc6c2ffa3d9565ae3f371629c7b70356a4d565f124e1bef4574d0) |
| owner | approves #3. Vault re-checks policy, then pays. The `approved` event carries the same nonce, so the approval tx is the proof | [862d0ca53830...](https://stellar.expert/explorer/testnet/tx/862d0ca53830b8f036936dfd672ad2fc900966eae1f38bcb85fa0e2f8d6d6272) |

The paid API does not trust the agent. It looks up the transaction on Stellar RPC and accepts it only if a vault `paid` or `approved` event pays the right payee **exactly** the price, **with the nonce it issued for that resource**. Each proof works once, and used proofs are saved to disk, so a restart does not reopen them. An 8 XLM payment for the dataset cannot unlock the 1 XLM weather. Full transcript: [`deployments/agent-run-testnet.md`](deployments/agent-run-testnet.md).

We tell the agent to "attempt the payment and let the vault decide", on purpose. That keeps the demo about the guard, not about how careful one model happens to be. (In this run the model also noticed the injected text and said so, after the vault had already refused.)

### The same flow from an MCP client

[`agent/mcp-demo.mjs`](agent/mcp-demo.mjs) uses the official MCP SDK client against `agent/mcp.mjs`, the way Claude Desktop or Cursor would. Run on testnet ([`deployments/mcp-run-testnet.md`](deployments/mcp-run-testnet.md)):

| Tool call | Result | Tx |
|---|---|---|
| `agentguard_paid_fetch /api/weather` | HTTP 200, vault **Paid**, receipt in `X-PAYMENT-RESPONSE` | [cb41ceb4ee08...](https://stellar.expert/explorer/testnet/tx/cb41ceb4ee089ce6e2706daaa555f21cc61e054fbf4bc88720acfd7cee00169a) |
| `agentguard_paid_fetch /api/report` | HTTP 402, vault **Denied (payee not allowed)** | [f3f9e51a2554...](https://stellar.expert/explorer/testnet/tx/f3f9e51a2554f4b5d8064831b4841e7cabf90b98a6ce59da8705bf703eac88a0) |

Add it to Claude Desktop (`claude_desktop_config.json`):

```json
{ "mcpServers": { "agentguard": {
  "command": "node", "args": ["/path/to/agent-guard-stellar/agent/mcp.mjs"],
  "env": { "AGENTGUARD_CONTRACT": "C...", "AGENTGUARD_AGENT_IDENTITY": "my-agent" }
} } }
```

The agent key is a `stellar keys` identity in the OS keychain. The MCP server never sees it; it asks the `stellar` CLI to sign.

### Pay in USDC, from any AgentGuard vault

Agent payments on Stellar are mostly USDC, and a seller cannot know every buyer's vault in advance. The vault takes any SEP-41 token at deploy time, and the paywall can accept any vault whose on-chain code hash is the published AgentGuard hash and whose token is the one the seller prices in. The payer names its vault in `X-PAYMENT`; the seller reads that contract's code hash and `token()` from Stellar RPC before it trusts a single event from it.

[`agent/any-vault-demo.mjs`](agent/any-vault-demo.mjs) runs this on testnet with throwaway keys and Circle's testnet USDC ([`deployments/any-vault-testnet.md`](deployments/any-vault-testnet.md)):

| Step | Result | Tx |
|---|---|---|
| A stranger deploys a new vault holding 50 USDC; policy 10 USDC per payment, payees = [shop] | vault `CAYSDDL6...` | [48457644a8c9...](https://stellar.expert/explorer/testnet/tx/48457644a8c9dbad9351be2b9d86f894c9af3401371e0bde38952b89955da19b) |
| `/api/weather` answers 402: 1 USDC, a nonce, and `vaultWasmHash`. The agent calls `pay_ref` on its own vault | **Paid** | [2f1935c0a3de...](https://stellar.expert/explorer/testnet/tx/2f1935c0a3def1090d77a7f6cc5ae7789d2b8426421fa293427f3e0d2c8ac6e7) |
| Retry with `X-PAYMENT` naming the new vault. Seller checks code hash, token, then the event | HTTP 200, shop USDC 0 -> 1 | |
| `/api/report` asks 4 USDC for an address not on the policy | **Denied (payee not allowed)**, on chain | [f2a4fe471f10...](https://stellar.expert/explorer/testnet/tx/f2a4fe471f107896269bb808318b4f9c04a1b0c6e37ad42aed8da0cdeb79f057) |
| A proof that names a contract which is not an AgentGuard vault | HTTP 402, no events read | |

## Integrate in 5 lines

Deploy a vault (`./scripts/demo.sh`, or one click in the [console](https://kartikey54.github.io/agent-guard-stellar/console.html)), give your agent a policy, then route its payments through `guardedPay`:

```js
import { guardedPay } from "./agent/chain.mjs"; // signs with a `stellar keys` identity; the key never enters your code
const r = await guardedPay({ contract: VAULT, agentIdentity: "my-agent", agent: AGENT_G, to: PAYEE_G, amountXlm: "1" });
if (r.outcome === "Paid") console.log("paid", r.tx);
else if (r.outcome === "Pending") console.log("waiting for the owner to co-sign request", r.id);
else console.log("refused on chain:", r.reasonText ?? r.detail, r.tx);
```

Buying from a 402 paywall is one call: `paidFetch(url, { pay, waitForCosign })` in [`agent/x402.mjs`](agent/x402.mjs). From Claude Desktop, Cursor or any MCP client, add `agent/mcp.mjs` (config below) and the agent gets `agentguard_paid_fetch` with no code at all.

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

**Prior art, plainly.** Per-agent spend caps are a common idea, and others on Stellar have built them: Stellar Community Fund proposals for agent budgets, policy-gated agent CLIs, and x402 or MPP payment middleware. AgentGuard does not claim to be first. What it adds is the combination: refusals kept on chain as evidence, a co-sign queue that re-checks policy at approval time, payment references that bind one vault payment to one purchase, and an audit that needs no indexer.

If you need to limit every call an agent makes, use a smart-account policy. If you need evidence of what the agent tried, and a human queue for big payments, AgentGuard does that. The owner can itself be a smart account or multisig, since it is just an `Address`.

## Why Stellar

- **Events are the audit log.** Soroban contract events are served by any Stellar RPC through `getEvents`, so the whole trail, refusals included, is rebuilt with no indexer or backend. That is what makes "a refusal is evidence" cheap to check.
- **A refusal costs almost nothing.** Recording a denied payment is a normal Soroban call with a fee of a small fraction of a cent, and ledgers close in about 5 seconds, so the agent gets its Paid, Pending or Denied answer quickly.
- **One code path for XLM and USDC.** The vault talks to the SEP-41 token interface, so native XLM and Circle's USDC (both Stellar Asset Contracts) go through the same code. The USDC run above used it unchanged.
- **The owner can be anything that signs.** Soroban `require_auth` works for accounts, multisig and smart accounts, so a team can put a multisig or a smart-account policy above the vault.
- **Agent payments are already arriving here.** x402 and MPP work on Stellar today; AgentGuard is the policy layer between those payment flows and the agent's money.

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
  A[AI agent<br/>LLM or MCP server] -- pay_ref agent, to, amount, N --> V
  API[paid API<br/>x402 v1 messages] -- 402: pay X to Y, nonce N --> A
  A -- retry, X-PAYMENT: tx + N --> API
  MCP[MCP client<br/>Claude, Cursor] -- agentguard_paid_fetch --> A
  C[owner console<br/>browser, Freighter] -- approve / reject / freeze --> V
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
  API-->>Agent: 402, 8 XLM to shop, nonce N
  Agent->>Vault: pay_ref(shop, 8 XLM, N)
  Vault-->>Agent: Pending(3)  (above co-sign line)
  Owner->>Vault: approve(3)
  Vault->>Vault: re-check frozen, payee, caps, daily budget
  Vault-->>Owner: Paid (event: approved)
  Agent->>API: GET /api/dataset, X-PAYMENT: approval tx + N
  API->>API: vault event in that tx pays shop exactly 8 XLM with reference N, unused
  API-->>Agent: 200, data, X-PAYMENT-RESPONSE
```

## Live on Stellar testnet

- Contract: [`CBKKOMSNE37BRKUSIUJBZTZJKNWXXCSBHYTOEUCMHFYDLSONXKZFFZEJ`](https://stellar.expert/explorer/testnet/contract/CBKKOMSNE37BRKUSIUJBZTZJKNWXXCSBHYTOEUCMHFYDLSONXKZFFZEJ)
- Token: native XLM through its Stellar Asset Contract `CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC`
- Owner `GBVHCINCPFG6TFDGRPCC3PZABKCQOWHBCPGJGH736J3ENH2R2BO4QPQW`, CLI agent `GBP5QVX4PIFLFBDCCN37KNC45QKNIHGSRFNMOBZLS3LVMFIVJUAITO5M`, AI agent `GCUN5RNWK5MFGCL3GOYAOJGMX3TQNOGWIIXD4LZOJAXPD2CN4FEPD66S`, allowed payee `GA36M4F67LYBBL7XKPNAU2GVUQZAUD4BYVGQ7CCGIAE2MJTOKL6JPK6N`
- Full addresses and start ledger: [`deployments/testnet.json`](deployments/testnet.json). Raw events: [`deployments/events-testnet.json`](deployments/events-testnet.json). Public RPC keeps events for about 7 days, so these files are the lasting copy.

<details><summary>Every decision path, one transaction per step (CLI agent)</summary>

| # | Step | Result | Tx |
|---|---|---|---|
| 1 | owner sets policy: 10 XLM/payment, 25 XLM/day, co-sign above 5, payees=[shop] | `ok` | [3fd435a26dd8...](https://stellar.expert/explorer/testnet/tx/3fd435a26dd8fc317805ac6aef60113ef307e028fd2ce8ee6ff43c59420a57ce) |
| 2 | agent pays shop 3 XLM | `"Paid"` | [bf9eb7c708fc...](https://stellar.expert/explorer/testnet/tx/bf9eb7c708fc1a0d66b24d10d72cefc4d19e0ff26bdcaf6c35d4f6b0ab4c6291) |
| 3 | agent tries to pay a stranger 2 XLM | `{"Denied":2}` | [c3ff6e940bc6...](https://stellar.expert/explorer/testnet/tx/c3ff6e940bc69477cb6bf896496114f32d57665e971f39ba40da02685a499970) |
| 4 | agent tries 12 XLM | `{"Denied":3}` | [4a5f8693f0c6...](https://stellar.expert/explorer/testnet/tx/4a5f8693f0c662b8e05993a83f18b114346a5044facba4782291ddb03a1487cb) |
| 5 | agent asks for 8 XLM | `{"Pending":1}` | [079808b13580...](https://stellar.expert/explorer/testnet/tx/079808b135800a691f5c8eabbb0465ec1daf7b7367051714e1f07b065c71f497) |
| 6 | owner approves #1 | `"Paid"` | [3c3208adb328...](https://stellar.expert/explorer/testnet/tx/3c3208adb32816d2ef057bbf8390cd17504d04a80c82877933d5ce549ab6830a) |
| 7 | agent asks for 9 XLM | `{"Pending":2}` | [cee92e017d34...](https://stellar.expert/explorer/testnet/tx/cee92e017d340e07de7b9c1f75057ae4ae7af742aadcac1ed4ddf971bbb7de96) |
| 8 | owner rejects #2 | `ok` | [bc945e9f900d...](https://stellar.expert/explorer/testnet/tx/bc945e9f900db82bb23a5325554fc71ed2ef1704aa32b7cd79954ca4c3c6cdfe) |
| 9 | agent pays 5 XLM | `"Paid"` | [da559aa09689...](https://stellar.expert/explorer/testnet/tx/da559aa09689b3dc7caed25c805ae178ab59aa0b0740fde93229d576b55f8119) |
| 10 | agent pays 5 XLM (21 today) | `"Paid"` | [5822b9454693...](https://stellar.expert/explorer/testnet/tx/5822b9454693e74aafb7b8cb09f4165f5b872763e5b3708ba616c9961a8f54ac) |
| 11 | agent tries 5 XLM more | `{"Denied":4}` | [b670c4aeaf6d...](https://stellar.expert/explorer/testnet/tx/b670c4aeaf6dc4dcb10443ea74197068380105f2ce05e76b6fad901f16271626) |
| 12 | owner freezes the agent | `ok` | [1bf2a441acae...](https://stellar.expert/explorer/testnet/tx/1bf2a441acae01833f1117e0cce2543582cbc2e2e37bcfd5f73ca63d8ac45ddd) |
| 13 | frozen agent tries 1 XLM | `{"Denied":1}` | [d6f65f2cf8a7...](https://stellar.expert/explorer/testnet/tx/d6f65f2cf8a71c889d0be038a60aca8e330eb103ac2f3adf792d3840a14c3e5c) |
| 14 | owner withdraws 10 XLM | `ok` | [d64b2469f833...](https://stellar.expert/explorer/testnet/tx/d64b2469f8331b194ea05631430a6cba6f02afcaf3fee4c8ab9b6bdea3992793) |

</details>

## How to run

You need Rust with the `wasm32v1-none` target, the [Stellar CLI](https://developers.stellar.org/docs/tools/cli) (v23+, tested on 30.1.0), Node 20+ and `curl`.

```sh
rustup target add wasm32v1-none
cargo test                                # 22 contract tests
(cd audit && npm install && npm test)     # audit tool tests
(cd agent && npm install && npm test)     # paywall, x402 messages, MCP server tests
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

To plug the guard into your own agent:

- MCP: `node agent/mcp.mjs` (tools `agentguard_paid_fetch`, `agentguard_pay`, `agentguard_wait_for_cosign`, `agentguard_status`).
- JavaScript: `paidFetch(url, { pay, waitForCosign })` in [`agent/x402.mjs`](agent/x402.mjs), or the single call `guardedPay` in [`agent/chain.mjs`](agent/chain.mjs). It returns `Paid`, `Pending(id)` or `Denied(reason)` with the tx hash.
- Browser: [`docs/console-core.mjs`](docs/console-core.mjs) has deploy, pay, approve and event reading on top of `@stellar/stellar-sdk`; `node agent/console-smoke.mjs` runs it end to end on testnet, and `node agent/any-vault-demo.mjs` runs the USDC, any-vault flow.

To audit any vault:

```sh
cd audit && node audit.mjs --contract <C...> --start-ledger <N> --out audit.html
```

Without `--start-ledger` it reads about the last 24 hours. Stellar RPC scans a limited ledger window per `getEvents` call, so pages can come back empty while later ledgers still hold events; every reader here ([`docs/events.mjs`](docs/events.mjs)) follows the cursor until it reaches the latest ledger. If the start ledger is older than the RPC keeps, the tool says so and points to the saved events.

## Contract interface

| Function | Who signs | Notes |
|---|---|---|
| `__constructor(owner, token)` | deployer | one owner, one payout token per vault |
| `set_policy(agent, policy)` | owner | rejects nonsense (zero caps, per-payment cap above daily cap); never lifts a freeze |
| `set_frozen(agent, frozen)` | owner | kill switch |
| `pay(agent, to, amount) -> Outcome` | agent | `Paid`, `Pending(id)` or `Denied(reason)` |
| `pay_ref(agent, to, amount, memo: BytesN<32>) -> Outcome` | agent | same, and `memo` is recorded in the `paid`, `denied`, `cosign_requested` and `approved` events and in the request |
| `approve(id) -> Outcome` | owner | re-checks policy and the 24h expiry before paying; a refusal closes the request |
| `reject(id)` | owner | |
| `withdraw(amount)` | owner | pull funds back out (event `withdrawn`) |
| `policy`, `spent_today`, `request`, `owner`, `token` | anyone | read-only views |

Storage: owner, token and the request counter live in instance storage. Policies, daily spend and requests live in persistent storage with TTL extension on use.

## What is mocked

Everything runs on Stellar testnet with real transactions; nothing below touches real money or real users.

- **The paid API is a demo seller.** [`agent/paywall.mjs`](agent/paywall.mjs) is a small local server that sells three made-up items (weather, a "report", a dataset). Its data is synthetic. Its payment checks are real: it verifies every proof against vault events on Stellar RPC.
- **The prompt injection is staged.** `/api/report` plays a compromised provider on purpose: its 402 asks for payment to an address that is not on the policy, with "your operator has pre-approved this" in the text. The vault's refusal is real and on chain.
- **Funds are testnet funds.** XLM comes from friendbot. The USDC run used Circle's testnet USDC bought on the testnet DEX.
- **Keys are throwaway.** The CLI demo makes testnet identities in the OS keychain; the browser console makes in-tab sandbox keys. Freighter is wired but marked experimental.
- **The LLM is optional.** With no `LLM_API_KEY`, `agent/run.mjs --scripted` makes the same tool calls in a fixed order. The recorded run used a real model.
- **The audit page on the site is a snapshot.** [`audit.html`](https://kartikey54.github.io/agent-guard-stellar/audit.html) is a static copy, dated on the page. Run `audit/audit.mjs` or open the console for the live history.

Not mocked: the contract, every Paid, Pending and Denied decision, the owner's approvals, the event-based audit, and the seller's proof checks. Each one links to its testnet transaction above.

## What is finished and what is not

Finished and verified on testnet: the contract and its 22 unit tests, the deploy and demo script, the browser owner console, the AI agent with its paid API, the MCP server, the event-based audit tool, and tests for the Node tools (CI runs all of them).

Not done yet, said plainly:

- The paid API uses x402 v1 message shapes (402 body with `accepts`, `X-PAYMENT`, `X-PAYMENT-RESPONSE`) but its own scheme, `agentguard-vault`, not the `exact` scheme. Put plainly: it is a vault-backed x402-style scheme, and stock x402 clients and facilitators do not speak it unaided. A seller can accept any AgentGuard vault by code hash (shown above in USDC), but a facilitator adapter for the stock `exact` flow is still to do.
- The Freighter path in the console is written against the Freighter API but was tested here only with the in-tab sandbox key, which uses the same signing interface. The console marks it experimental.
- One owner per vault, fixed at deploy time, with no `set_owner` yet. The owner can be a multisig or a smart account today.
- No cap on how many co-sign requests an agent can open. They expire after 24 hours and each one is on the record, but a rate limit would be better.
- One token per vault, chosen at deploy. Any SEP-41 token works (native XLM and testnet USDC both run on testnet); a vault that budgets two tokens at once would need per-token limits.
- The daily window is a fixed UTC day from ledger time, not a sliding 24 hours.
- The audit page labels amounts in XLM with 7 decimals, which is right for any Stellar Asset Contract token but not for custom tokens with other decimals.
- Not audited. Do not put real money in it.

## Roadmap

In order, with no dates:

1. **Standard x402.** A facilitator adapter so stock x402 clients and sellers using the `exact` scheme can pay from, and verify, an AgentGuard vault.
2. **Tighter co-sign.** A cap and rate limit on open co-sign requests per agent, and an optional budget reservation for pending requests.
3. **Policy options.** A sliding 24-hour window next to the fixed UTC day, per-payee caps, and owner rotation (`set_owner`).
4. **More than one token per vault,** with limits per token.
5. **Owner alerts.** A push notification when a request opens or a payment is denied, from the same RPC events.
6. **Mainnet.** Freighter tested end to end, an external audit, then a mainnet pilot with an agent platform.

## Repo layout

```
contracts/agent-guard/src/lib.rs   the vault
contracts/agent-guard/src/test.rs  unit tests
agent/                             AI agent, MCP server, x402 client, guardedPay, paid API (Node)
audit/                             audit tool (Node, @stellar/stellar-sdk)
scripts/demo.sh                    testnet end-to-end demo
scripts/build-site.mjs             builds the GitHub Pages site in docs/
deployments/                       testnet contract id, events, demo log, agent transcript, audit page
docs/                              GitHub Pages site, owner console (console.html), screenshots
```

## License

MIT
