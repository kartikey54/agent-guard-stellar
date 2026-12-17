#!/usr/bin/env node
// Build the static GitHub Pages site in docs/ from the committed testnet run:
// docs/index.html (overview + the AI agent run) and docs/audit.html (the audit page).
import { copyFileSync, readFileSync, writeFileSync } from "node:fs";

const root = new URL("..", import.meta.url).pathname;
const dep = JSON.parse(readFileSync(`${root}deployments/testnet.json`, "utf8"));
const run = JSON.parse(readFileSync(`${root}deployments/agent-run-testnet.json`, "utf8"));
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);
const VIDEO = process.env.VIDEO_URL ?? "";
const linkify = (t) =>
  esc(t).replace(/https:\/\/stellar\.expert\/explorer\/testnet\/tx\/([0-9a-f]{10})[0-9a-f]+/g, (u, h) => `<a href="${u}">${h}...</a>`);
const cls = (t) => (/Denied/.test(t) ? "denied" : /Pending/.test(t) ? "pending" : /-> Paid/.test(t) ? "paid" : "");
const rows = run.transcript
  .filter((t) => !/paid API on http/.test(t.text))
  .map((t) => `<tr class="${cls(t.text)}"><td class="who">${esc(t.who)}</td><td>${linkify(t.text)}</td></tr>`)
  .join("\n");

copyFileSync(`${root}deployments/audit-testnet.html`, `${root}docs/audit.html`);
writeFileSync(
  `${root}docs/index.html`,
  `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>AgentGuard: a spend-policy vault for AI agents on Stellar</title><style>
body{font:16px/1.55 system-ui,sans-serif;margin:0;background:#f7f6f2;color:#1b1b1b}
main{max-width:960px;margin:0 auto;padding:40px 20px 60px}
h1{font-size:34px;margin:0 0 6px;letter-spacing:-.01em}h2{font-size:20px;margin:36px 0 10px}
.lead{font-size:19px;color:#333;max-width:720px}.links a{display:inline-block;margin:14px 10px 0 0;padding:8px 14px;border-radius:8px;background:#1b1b1b;color:#fff;text-decoration:none;font-size:14px}
.links a.alt{background:#fff;color:#1b1b1b;border:1px solid #ccc}
.grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(260px,1fr));gap:12px}
.card{background:#fff;border:1px solid #e3e1da;border-radius:10px;padding:14px 16px}.card b{display:block;margin-bottom:4px}
table{width:100%;border-collapse:collapse;background:#fff;border:1px solid #e3e1da;border-radius:10px;overflow:hidden}
td{padding:8px 10px;border-bottom:1px solid #eee;font-size:14px;vertical-align:top;overflow-wrap:anywhere}td.who{font-weight:600;width:60px}
tr.denied td{background:#fff4f2}tr.pending td{background:#fffbeb}tr.paid td{background:#f3fbf5}
.mono{font-family:ui-monospace,Menlo,monospace;font-size:13px;overflow-wrap:anywhere}.small{color:#666;font-size:14px}a{color:#1d4ed8}
</style></head><body><main>
<h1>AgentGuard</h1>
<p class="lead">A spend-policy vault for AI agents on Stellar. You give an agent a budget, not your keys. When an agent is tricked into paying a stranger, the chain says no and keeps the receipt.</p>
<div class="links"><a href="console.html">Try the owner console (testnet)</a>${VIDEO ? `<a href="${esc(VIDEO)}">Watch the demo (1:39)</a>` : ""}<a href="audit.html">Audit trail from chain events</a><a class="alt" href="https://github.com/kartikey54/agent-guard-stellar">Source on GitHub</a><a class="alt" href="https://stellar.expert/explorer/testnet/contract/${esc(dep.contract)}">Contract on testnet</a></div>

${VIDEO ? `<h2 id="demo">Demo (1:39)</h2><video src="demo.mp4" controls preload="metadata" style="width:100%;border-radius:10px;background:#000"></video>` : ""}

<h2>What is different</h2>
<div class="grid">
<div class="card"><b>Denials stay on the record</b>A refused payment does not revert. It returns a reason and emits an event, so a prompt-injected or looping agent leaves evidence instead of silent failed transactions.</div>
<div class="card"><b>Human co-sign with a re-check</b>Big payments wait for the owner. Policy is checked again at approval time and requests expire after 24 hours, so a freeze or a spent budget still wins.</div>
<div class="card"><b>Approve from the browser</b>The <a href="console.html">owner console</a> deploys your own test vault, lets a test agent spend, and gives you Approve, Reject and Freeze buttons. Sandbox keys, or Freighter (experimental).</div>
<div class="card"><b>USDC, from any AgentGuard vault</b>A paid API checks the paying vault's on-chain code hash and token, then its events, so it can take USDC from a vault it has never seen. <a href="https://github.com/kartikey54/agent-guard-stellar/blob/main/deployments/any-vault-testnet.md">Testnet run</a>.</div>
<div class="card"><b>Audit with no indexer</b>The full history is rebuilt from Stellar RPC events alone, following the RPC cursor to the chain tip. No database, no backend to trust.</div>
</div>

<h2>An LLM agent shopping through the vault (testnet, ${esc(run.mode === "llm" ? "real LLM run" : "scripted run")})</h2>
<p class="small">The agent buys from a small paid API that speaks x402 v1 messages with a custom scheme, <span class="mono">agentguard-vault</span>: a 402 with a fresh nonce, a vault payment carrying that nonce as its reference, a retry with X-PAYMENT, and an X-PAYMENT-RESPONSE receipt. The API accepts a proof only if the vault event pays the right payee the exact price with that nonce, once. One provider is compromised and asks for payment to an address the owner never allowed. The agent is told to let the vault decide, and it does.</p>
<table>${rows}</table>
<p class="small">Vault <span class="mono">${esc(dep.contract)}</span>. AI agent <span class="mono">${esc(run.agent)}</span>. Testnet only, synthetic data only.</p>
</main></body></html>`,
);
console.log("docs/index.html and docs/audit.html written");
