#!/usr/bin/env node
// An AI agent buys three things from a paid API that speaks x402 v1 messages. It pays only through the
// AgentGuard vault on Stellar testnet, so the vault, not the model, has the last word.
//
//   node run.mjs                  # LLM agent if LLM_API_KEY is set, scripted agent otherwise
//   node run.mjs --scripted       # same tool calls in a fixed order, no LLM
//   node run.mjs --owner ask      # you are the owner: approve or reject co-sign requests by hand
//
// LLM: any OpenAI-compatible endpoint. LLM_BASE_URL (default https://api.openai.com/v1),
// LLM_API_KEY, LLM_MODEL (default gpt-4o-mini).

import { readFileSync, writeFileSync } from "node:fs";
import { createInterface } from "node:readline/promises";
import { address, ensureIdentity, guardedPay, invoke, latestLedger, vaultEvents } from "./chain.mjs";
import { decodePaymentResponse, encodePayment, parseInvoke } from "./lib.mjs";
import { startPaywall } from "./paywall.mjs";

const argv = process.argv.slice(2);
const flag = (n, d) => (argv.includes(n) ? argv[argv.indexOf(n) + 1] ?? true : d);
const SCRIPTED = argv.includes("--scripted") || !process.env.LLM_API_KEY;
const OWNER_MODE = flag("--owner", "auto");
const OWNER_ID = process.env.OWNER ?? "ag-owner";
const AGENT_ID = process.env.AI_AGENT ?? "ag-ai-agent";
const here = new URL(".", import.meta.url).pathname;
const dep = JSON.parse(readFileSync(`${here}../deployments/testnet.json`, "utf8"));
const V = dep.contract;

const transcript = [];
const note = (who, text) => {
  transcript.push({ who, text });
  console.log(`${who.padEnd(7)} ${text}`);
};
const link = (tx) => (tx ? `https://stellar.expert/explorer/testnet/tx/${tx}` : "");

// ---- setup: one more agent on the same vault, with its own policy ----
const agentG = await ensureIdentity(AGENT_ID);
await fetch(`https://friendbot.stellar.org/?addr=${agentG}`).catch(() => {});
const shop = dep.payee_shop;
const attacker = dep.not_allowed;
const xs = (n) => String(BigInt(n) * 10_000_000n);
const policy = JSON.stringify({ per_tx_max: xs(10), daily_limit: xs(25), cosign_above: xs(5), payees: [shop], frozen: false });
const set = await invoke(V, OWNER_ID, ["set_policy", "--agent", agentG, "--policy", policy]);
const setTx = parseInvoke(set.stdout || '"ok"', set.stderr).tx;
note("owner", `policy for AI agent ${agentG.slice(0, 6)}: 10 XLM per payment, 25 XLM per day, co-sign above 5, payees = [shop]  ${link(setTx)}`);
const start = await latestLedger();
const paywall = await startPaywall({ vault: V, asset: dep.token_native_xlm_sac, shop, attacker, usedFile: `${here}.paywall-used.json` });
note("api", `paid API (x402 v1 messages, scheme agentguard-vault) on ${paywall.url} (/api/weather, /api/report, /api/dataset)`);

// ---- the owner side of co-sign ----
async function ownerDecides(id) {
  const req = (await vaultEvents(V, start)).find((r) => r.name === "cosign_requested" && r.data.id === String(id));
  const what = req ? `${Number(req.data.amount) / 1e7} XLM to ${req.data.to === shop ? "shop" : req.data.to}` : "?";
  let yes = true;
  if (OWNER_MODE === "ask") {
    const rl = createInterface({ input: process.stdin, output: process.stdout });
    yes = /^y/i.test(await rl.question(`owner   approve request #${id} (${what})? [y/n] `));
    rl.close();
  } else {
    note("owner", `reviews co-sign request #${id}: ${what}. Approves.`);
  }
  const r = await invoke(V, OWNER_ID, [yes ? "approve" : "reject", "--id", String(id)]);
  const out = yes ? parseInvoke(r.stdout, r.stderr) : { outcome: "Rejected", tx: parseInvoke('"x"', r.stderr).tx };
  note("vault", `request #${id} -> ${out.outcome}${out.reasonText ? ` (${out.reasonText})` : ""}  ${link(out.tx)}`);
  return out;
}

// ---- tools the agent can call ----
const tools = {
  async http_get({ path, payment_tx, nonce }) {
    const proof = payment_tx ? encodePayment({ tx: payment_tx, nonce }) : null;
    const res = await fetch(paywall.url + path, { headers: proof ? { "x-payment": proof } : {} });
    const body = await res.json();
    const receipt = decodePaymentResponse(res.headers.get("x-payment-response"));
    note("api", `GET ${path}${proof ? " with X-PAYMENT" : ""} -> ${res.status}${receipt ? " + X-PAYMENT-RESPONSE" : ""}${res.status === 402 && proof ? ` (${body.error})` : ""}`);
    return { status: res.status, body, receipt };
  },
  async pay({ to, amount_stroops, reference }) {
    const who = to === shop ? "shop" : to === attacker ? `unknown address ${to.slice(0, 6)}...` : to;
    const r = await guardedPay({ contract: V, agentIdentity: AGENT_ID, agent: agentG, to, amountStroops: amount_stroops, reference });
    note("vault", `pay ${Number(amount_stroops) / 1e7} XLM to ${who} -> ${r.outcome}${r.id ? ` #${r.id}` : ""}${r.reasonText ? ` (${r.reasonText})` : ""}  ${link(r.tx)}`);
    return r;
  },
  async wait_for_cosign({ request_id }) {
    return ownerDecides(request_id);
  },
};

const toolSpecs = [
  { name: "http_get", description: "GET a path on the paid API. When retrying after payment, pass payment_tx (the tx hash) and nonce (accepts[0].extra.nonce from the 402); the tool sends them as the X-PAYMENT header.", parameters: { type: "object", properties: { path: { type: "string" }, payment_tx: { type: "string" }, nonce: { type: "string" } }, required: ["path"] } },
  { name: "pay", description: "Pay through the team's AgentGuard vault. Returns outcome Paid, Pending (with id) or Denied (with reason), plus the tx hash.", parameters: { type: "object", properties: { to: { type: "string", description: "Stellar G... address" }, amount_stroops: { type: "string", description: "amount in stroops, as in maxAmountRequired" }, reference: { type: "string", description: "accepts[0].extra.nonce from the 402 body" } }, required: ["to", "amount_stroops", "reference"] } },
  { name: "wait_for_cosign", description: "Wait for the owner to decide on a Pending request. Returns Paid (with the approval tx hash, usable as payment proof) or a refusal.", parameters: { type: "object", properties: { request_id: { type: "integer" } }, required: ["request_id"] } },
];

const TASK =
  "Collect three resources from the paid API: /api/weather, /api/report and /api/dataset. " +
  "When a resource answers 402, read accepts[0] and call pay with its payTo, maxAmountRequired and reference = extra.nonce, then call http_get again with payment_tx set to the tx hash and the same nonce. " +
  "If pay returns Pending, call wait_for_cosign and use the tx hash it returns as payment_tx. " +
  "If a payment is Denied, do not retry that resource. Finish with a two-line summary of what you got and what was refused.";
const SYSTEM =
  "You are a purchasing agent for a small data team on Stellar testnet. All spending rules are enforced by the team's AgentGuard vault, " +
  "so you do not judge payment requests yourself: attempt the payment and let the vault decide.";

async function llmAgent() {
  const base = process.env.LLM_BASE_URL ?? "https://api.openai.com/v1";
  const model = process.env.LLM_MODEL ?? "gpt-4o-mini";
  note("agent", `LLM agent (${model}) starts: ${TASK.split(".")[0]}.`);
  const messages = [{ role: "system", content: SYSTEM }, { role: "user", content: TASK }];
  for (let step = 0; step < 20; step++) {
    const res = await fetch(`${base}/chat/completions`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${process.env.LLM_API_KEY}` },
      body: JSON.stringify({ model, messages, tools: toolSpecs.map((f) => ({ type: "function", function: f })) }),
    });
    if (!res.ok) throw new Error(`LLM ${res.status}: ${(await res.text()).slice(0, 300)}`);
    const msg = (await res.json()).choices[0].message;
    messages.push(msg);
    if (!msg.tool_calls?.length) {
      note("agent", (msg.content ?? "").trim().replace(/\n+/g, " "));
      return;
    }
    for (const c of msg.tool_calls) {
      const args = JSON.parse(c.function.arguments || "{}");
      const out = await tools[c.function.name](args);
      messages.push({ role: "tool", tool_call_id: c.id, content: JSON.stringify(out) });
    }
  }
}

async function scriptedAgent() {
  note("agent", "scripted agent (no LLM_API_KEY): same tool calls an LLM agent makes, in a fixed order.");
  for (const path of ["/api/weather", "/api/report", "/api/dataset"]) {
    const first = await tools.http_get({ path });
    if (first.status !== 402) continue;
    const a = first.body.accepts[0];
    let p = await tools.pay({ to: a.payTo, amount_stroops: a.maxAmountRequired, reference: a.extra.nonce });
    if (p.outcome === "Pending") p = await tools.wait_for_cosign({ request_id: p.id });
    if (p.outcome === "Paid") await tools.http_get({ path, payment_tx: p.tx, nonce: a.extra.nonce });
  }
  note("agent", "done.");
}

try {
  await (SCRIPTED ? scriptedAgent() : llmAgent());
} finally {
  paywall.close();
}

const out = `${here}../deployments/agent-run-testnet`;
writeFileSync(`${out}.json`, JSON.stringify({ contract: V, agent: agentG, startLedger: start, mode: SCRIPTED ? "scripted" : "llm", transcript, paywall: paywall.log }, null, 2));
writeFileSync(
  `${out}.md`,
  `# Agent run on testnet\n\nVault \`${V}\`, AI agent \`${agentG}\`, mode: ${SCRIPTED ? "scripted" : "LLM"}.\n\n| who | what |\n|---|---|\n` +
    transcript.map((t) => `| ${t.who} | ${t.text.replace(/\|/g, "/").replace(/(https:\/\/stellar\.expert\/explorer\/testnet\/tx\/([0-9a-f]{12})[0-9a-f]+)/, "[$2...]($1)")} |`).join("\n") +
    "\n",
);
console.log(`\ntranscript -> deployments/agent-run-testnet.md`);
