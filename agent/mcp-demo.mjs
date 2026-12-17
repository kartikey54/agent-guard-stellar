#!/usr/bin/env node
// An MCP client (the official SDK client, as Claude Desktop or Cursor would use) talks to
// mcp.mjs and buys from the paid API through the vault. Writes deployments/mcp-run-testnet.md.
import { readFileSync, writeFileSync } from "node:fs";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { ensureIdentity, invoke } from "./chain.mjs";
import { parseInvoke } from "./lib.mjs";
import { startPaywall } from "./paywall.mjs";

const here = new URL(".", import.meta.url).pathname;
const dep = JSON.parse(readFileSync(`${here}../deployments/testnet.json`, "utf8"));
const ID = process.env.AI_AGENT ?? "ag-ai-agent";
const agentG = await ensureIdentity(ID);
await fetch(`https://friendbot.stellar.org/?addr=${agentG}`).catch(() => {});
const xs = (n) => String(BigInt(n) * 10_000_000n);
const set = await invoke(dep.contract, process.env.OWNER ?? "ag-owner", ["set_policy", "--agent", agentG, "--policy",
  JSON.stringify({ per_tx_max: xs(10), daily_limit: xs(25), cosign_above: xs(5), payees: [dep.payee_shop], frozen: false })]);
const lines = [`owner sets policy for MCP agent ${agentG}: tx ${parseInvoke('"x"', set.stderr).tx}`];
const pw = await startPaywall({ vault: dep.contract, asset: dep.token_native_xlm_sac, shop: dep.payee_shop, attacker: dep.not_allowed });
const client = new Client({ name: "mcp-demo", version: "0" });
await client.connect(new StdioClientTransport({ command: process.execPath, args: [`${here}mcp.mjs`], env: { ...process.env, AGENTGUARD_AGENT_IDENTITY: ID } }));
try {
  lines.push(`tools: ${(await client.listTools()).tools.map((t) => t.name).join(", ")}`);
  for (const path of ["/api/weather", "/api/report"]) {
    const r = await client.callTool({ name: "agentguard_paid_fetch", arguments: { url: pw.url + path, wait_minutes: 0 } });
    const o = JSON.parse(r.content[0].text);
    lines.push(`agentguard_paid_fetch ${path} -> HTTP ${o.status}, vault ${o.payment?.outcome}${o.payment?.reasonText ? ` (${o.payment.reasonText})` : ""}, tx ${o.payment?.tx}${o.receipt ? `, X-PAYMENT-RESPONSE ok` : ""}`);
  }
} finally {
  await client.close();
  pw.close();
}
for (const l of lines) console.log(l);
writeFileSync(`${here}../deployments/mcp-run-testnet.md`, `# MCP client run on testnet\n\nVault \`${dep.contract}\`.\n\n${lines.map((l) => `- ${l}`).join("\n")}\n`);
