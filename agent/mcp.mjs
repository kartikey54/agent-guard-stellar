#!/usr/bin/env node
// AgentGuard as an MCP server (stdio). Any MCP client (Claude Desktop, Claude Code, Cursor,
// the OpenAI Agents SDK) gets four tools that spend only through the vault:
//
//   agentguard_paid_fetch    GET a URL; on an x402 402 with scheme agentguard-vault, pay through the vault and retry
//   agentguard_pay           pay an address directly (Paid / Pending / Denied, with the tx hash)
//   agentguard_wait_for_cosign  wait for the owner to decide on a Pending request
//   agentguard_status        the agent's policy and what it spent today
//
// Config (env): AGENTGUARD_CONTRACT (default: the demo vault in deployments/testnet.json),
// AGENTGUARD_AGENT_IDENTITY (a `stellar keys` identity, default ag-ai-agent). The agent's key
// stays in the OS keychain; this process only asks the stellar CLI to sign.

import { readFileSync } from "node:fs";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";
import { address, guardedPay, latestLedger, view, waitForDecision } from "./chain.mjs";
import { REASONS } from "./lib.mjs";
import { paidFetch } from "./x402.mjs";

const here = new URL(".", import.meta.url).pathname;
const contract =
  process.env.AGENTGUARD_CONTRACT ?? JSON.parse(readFileSync(`${here}../deployments/testnet.json`, "utf8")).contract;
const identity = process.env.AGENTGUARD_AGENT_IDENTITY ?? "ag-ai-agent";
let agentG;
const me = async () => (agentG ??= await address(identity));
const explain = (r) => ({ ...r, reasonText: r.reason ? REASONS[r.reason] : undefined, explorer: r.tx ? `https://stellar.expert/explorer/testnet/tx/${r.tx}` : undefined });
const out = (o) => ({ content: [{ type: "text", text: JSON.stringify(o, null, 2) }] });

const server = new McpServer({ name: "agentguard", version: "0.3.0" });

server.registerTool(
  "agentguard_paid_fetch",
  {
    description:
      "GET a URL. If it answers 402 with an x402 offer (scheme agentguard-vault), pay through the AgentGuard vault and retry. The vault enforces the owner's policy; a Denied payment is final, do not work around it.",
    inputSchema: { url: z.string().url(), wait_minutes: z.number().min(0).max(30).optional() },
  },
  async ({ url, wait_minutes = 5 }) => {
    const agent = await me();
    const start = await latestLedger();
    const r = await paidFetch(url, {
      vault: contract,
      pay: (p) => guardedPay({ contract, agentIdentity: identity, agent, ...p }),
      waitForCosign: wait_minutes > 0 ? (id) => waitForDecision(contract, id, start, { source: identity, timeoutMs: wait_minutes * 60_000 }) : undefined,
    });
    if (r.payment) r.payment = explain(r.payment);
    return out(r);
  },
);

server.registerTool(
  "agentguard_pay",
  {
    description: "Pay a Stellar address through the AgentGuard vault. Returns Paid, Pending (needs the owner) or Denied with a reason.",
    inputSchema: {
      to: z.string().regex(/^[GC][A-Z2-7]{55}$/),
      amount_xlm: z.string().regex(/^\d+(\.\d{1,7})?$/),
      reference: z.string().regex(/^[0-9a-f]{64}$/).optional(),
    },
  },
  async ({ to, amount_xlm, reference }) =>
    out(explain(await guardedPay({ contract, agentIdentity: identity, agent: await me(), to, amountXlm: amount_xlm, reference }))),
);

server.registerTool(
  "agentguard_wait_for_cosign",
  {
    description: "Wait for the vault owner to approve or reject a Pending request.",
    inputSchema: { request_id: z.number().int().min(1), wait_minutes: z.number().min(0).max(30).optional() },
  },
  async ({ request_id, wait_minutes = 5 }) => {
    const start = Math.max(1, (await latestLedger()) - 17_000);
    return out(explain(await waitForDecision(contract, request_id, start, { source: identity, timeoutMs: wait_minutes * 60_000 })));
  },
);

server.registerTool(
  "agentguard_status",
  { description: "This agent's policy on the vault and how much it has spent today (stroops).", inputSchema: {} },
  async () => {
    const agent = await me();
    const [policy, spent] = await Promise.all([
      view(contract, identity, ["policy", "--agent", agent]),
      view(contract, identity, ["spent_today", "--agent", agent]),
    ]);
    return out({ vault: contract, agent, policy, spent_today: spent });
  },
);

await server.connect(new StdioServerTransport());
