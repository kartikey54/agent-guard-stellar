#!/usr/bin/env node
// Rebuild an AgentGuard vault's audit trail from Stellar RPC events.
// Usage: node audit.mjs --contract C... [--start-ledger N] [--network testnet] [--out audit.html] [--json rows.json]

import { rpc, scValToNative } from "@stellar/stellar-sdk";
import { writeFileSync } from "node:fs";
import { describe, plain, renderHtml, short, summarize, xlm } from "./lib.mjs";

const RPC = { testnet: "https://soroban-testnet.stellar.org", mainnet: "https://mainnet.sorobanrpc.com" };

function args() {
  const a = process.argv.slice(2);
  const o = { network: "testnet", out: "audit.html" };
  for (let i = 0; i < a.length; i += 2) o[a[i].replace(/^--/, "").replace(/-(\w)/g, (_, c) => c.toUpperCase())] = a[i + 1];
  if (!o.contract) {
    console.error("usage: node audit.mjs --contract C... [--start-ledger N] [--network testnet] [--out audit.html]");
    process.exit(2);
  }
  return o;
}

async function fetchRows(server, contract, startLedger) {
  const rows = [];
  let cursor;
  for (let page = 0; page < 50; page++) {
    const req = { filters: [{ type: "contract", contractIds: [contract] }], limit: 200 };
    if (cursor) req.cursor = cursor;
    else req.startLedger = startLedger;
    const res = await server.getEvents(req);
    for (const e of res.events) {
      const topics = e.topic.map((t) => scValToNative(t));
      rows.push({
        name: String(topics[0]),
        agent: topics[1] ? String(topics[1]) : "",
        data: plain(scValToNative(e.value)),
        ledger: e.ledger,
        time: e.ledgerClosedAt?.replace("T", " ").replace("Z", ""),
        tx: e.txHash,
      });
    }
    if (res.events.length < 200) return rows;
    cursor = res.cursor;
  }
  console.warn("warning: stopped after 10,000 events; pass a later --start-ledger to see the rest");
  return rows;
}

const o = args();
const server = new rpc.Server(o.rpc ?? RPC[o.network]);
let start = Number(o.startLedger);
if (!start) {
  const latest = await server.getLatestLedger();
  start = Math.max(1, latest.sequence - 17_000); // about the last 24 hours
}
let rows;
try {
  rows = await fetchRows(server, o.contract, start);
} catch (err) {
  const msg = String(err?.message ?? err);
  if (/startLedger|ledger range|out of range|must be (between|within)/i.test(msg)) {
    console.error(`The RPC no longer has events from ledger ${start}.`);
    console.error("Public Stellar RPC keeps events for about 7 days. Options:");
    console.error("  - run without --start-ledger to read the last 24 hours");
    console.error("  - point --rpc at an RPC node with longer retention");
    console.error("  - for the demo vault in this repo, the saved trail is deployments/events-testnet.json");
    console.error(`(RPC said: ${msg})`);
    process.exit(3);
  }
  throw err;
}

for (const r of rows) console.log(`${r.ledger}  ${short(r.agent).padEnd(12)}  ${describe(r)}`);
const sum = summarize(rows);
console.log("\nper agent:");
for (const [a, s] of Object.entries(sum))
  console.log(`  ${short(a)}  paid ${xlm(s.paid)} XLM in ${s.payments}, denied ${s.denied}, waiting ${s.pending.size}${s.frozen ? ", FROZEN" : ""}`);

writeFileSync(o.out, renderHtml({ contract: o.contract, network: o.network, rows, generatedAt: new Date().toISOString() }));
if (o.json) writeFileSync(o.json, JSON.stringify(rows, (_, v) => (typeof v === "bigint" ? v.toString() : v), 2));
console.log(`\n${rows.length} events -> ${o.out}`);
