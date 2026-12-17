# Agent instructions

Soroban workspace for AgentGuard, a spend-policy vault for AI agents. Testnet only.

- Build: `stellar contract build` (needs `rustup target add wasm32v1-none`). Output: `target/wasm32v1-none/release/agent_guard.wasm`.
- Test: `cargo test` (contract) and `cd audit && npm install && npm test` (audit tool).
- Demo: `./scripts/demo.sh` deploys a fresh vault to testnet, funds it from friendbot, runs every decision path and writes `deployments/audit-testnet.html`.
- Audit any vault: `cd audit && node audit.mjs --contract <C...> --start-ledger <N>`.
- Contract code: `contracts/agent-guard/src/lib.rs`. Tests: `contracts/agent-guard/src/test.rs`.
- Never use mainnet keys or real funds with this repo.
