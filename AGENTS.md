# Agent instructions

Soroban workspace for AgentGuard, a spend-policy vault for AI agents. Testnet only.

- Build: `stellar contract build` (needs `rustup target add wasm32v1-none`). Output: `target/wasm32v1-none/release/agent_guard.wasm`.
- Test: `cargo test` (contract), `cd audit && npm install && npm test` (audit tool), `cd agent && npm install && npm test` (agent and paywall).
- Demo: `./scripts/demo.sh` deploys a fresh vault to testnet, funds it from friendbot, runs every decision path and writes `deployments/audit-testnet.html`.
- AI agent: `node agent/run.mjs` (LLM via LLM_BASE_URL/LLM_API_KEY/LLM_MODEL, scripted without a key). Reads `deployments/testnet.json`.
- Pages site: `node scripts/build-site.mjs` writes `docs/index.html` and `docs/audit.html`.
- Audit any vault: `cd audit && node audit.mjs --contract <C...> --start-ledger <N>`.
- Contract code: `contracts/agent-guard/src/lib.rs`. Tests: `contracts/agent-guard/src/test.rs`.
- Never use mainnet keys or real funds with this repo.
- Owner console: `docs/console.html` (static; logic in `docs/console-core.mjs`, live check `node agent/console-smoke.mjs`).
- MCP server: `node agent/mcp.mjs` (env AGENTGUARD_CONTRACT, AGENTGUARD_AGENT_IDENTITY); live client demo `node agent/mcp-demo.mjs`.
- Any-vault, USDC paywall check on testnet: `node agent/any-vault-demo.mjs` (writes `deployments/any-vault-testnet.md`). Event reading for every tool: `docs/events.mjs` (follows the RPC cursor to the chain tip).
