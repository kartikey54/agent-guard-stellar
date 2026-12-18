// Pure helpers: turn decoded AgentGuard events into an audit summary and an HTML page.
// Kept free of network calls so they can be unit tested.

export const REASONS = {
  1: "frozen",
  2: "payee not allowed",
  3: "over per-payment cap",
  4: "over daily limit",
  5: "no policy for this agent",
  6: "request expired",
};

const STROOPS = 10_000_000n;

export function xlm(stroops) {
  const v = BigInt(stroops);
  const neg = v < 0n;
  const a = neg ? -v : v;
  const whole = a / STROOPS;
  const frac = (a % STROOPS).toString().padStart(7, "0").replace(/0+$/, "");
  return `${neg ? "-" : ""}${whole}${frac ? "." + frac : ""}`;
}

export function short(addr) {
  return addr && addr.length > 12 ? `${addr.slice(0, 5)}...${addr.slice(-4)}` : addr;
}

// scValToNative output to plain JSON: bigints to strings, bytes to hex.
export function plain(v) {
  if (typeof v === "bigint") return v.toString();
  if (v instanceof Uint8Array) return Array.from(v, (b) => b.toString(16).padStart(2, "0")).join("");
  if (Array.isArray(v)) return v.map(plain);
  if (v && typeof v === "object") return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, plain(x)]));
  return v;
}

// The payment reference from pay_ref, shortened; empty for plain pay (all zeros).
export function ref(d) {
  return d?.memo && !/^0+$/.test(d.memo) ? ` [ref ${String(d.memo).slice(0, 8)}]` : "";
}

// A row is { name, agent, data, ledger, time, tx }.
export function summarize(rows) {
  const agents = {};
  const get = (a) =>
    (agents[a] ??= { paid: 0n, payments: 0, denied: 0, deniedBy: {}, pending: new Set(), frozen: false });
  for (const r of rows) {
    if (r.name === "withdrawn") continue; // owner action, not an agent
    const s = get(r.agent);
    const d = r.data ?? {};
    switch (r.name) {
      case "paid":
        s.paid += BigInt(d.amount);
        s.payments += 1;
        break;
      case "approved":
        s.paid += BigInt(d.amount);
        s.payments += 1;
        s.pending.delete(String(d.id));
        break;
      case "denied": {
        s.denied += 1;
        const why = REASONS[d.reason] ?? `code ${d.reason}`;
        s.deniedBy[why] = (s.deniedBy[why] ?? 0) + 1;
        break;
      }
      case "cosign_requested":
        s.pending.add(String(d.id));
        break;
      case "approval_denied": {
        s.pending.delete(String(d.id));
        s.denied += 1;
        const why = REASONS[d.reason] ?? `code ${d.reason}`;
        s.deniedBy[why] = (s.deniedBy[why] ?? 0) + 1;
        break;
      }
      case "rejected":
        s.pending.delete(String(d.id));
        break;
      case "freeze_set":
        s.frozen = Boolean(d.frozen);
        break;
    }
  }
  return agents;
}

export function describe(r) {
  const d = r.data ?? {};
  switch (r.name) {
    case "policy_set": {
      const p = d.policy ?? {};
      return `policy: max ${xlm(p.per_tx_max)} per payment, ${xlm(p.daily_limit)} per day, co-sign above ${xlm(p.cosign_above)}, ${(p.payees ?? []).length} payee(s)`;
    }
    case "paid":
      return `paid ${xlm(d.amount)} to ${short(d.to)} (today ${xlm(d.spent_today)})${ref(d)}`;
    case "denied":
      return `DENIED ${xlm(d.amount)} to ${short(d.to)}: ${REASONS[d.reason] ?? d.reason}${ref(d)}`;
    case "cosign_requested":
      return `asked owner to co-sign #${d.id}: ${xlm(d.amount)} to ${short(d.to)}${ref(d)}`;
    case "approved":
      return `owner approved #${d.id}: ${xlm(d.amount)} to ${short(d.to)}${ref(d)}`;
    case "rejected":
      return `owner rejected #${d.id}`;
    case "approval_denied":
      return `owner approval of #${d.id} REFUSED by policy: ${REASONS[d.reason] ?? d.reason}`;
    case "withdrawn":
      return `owner withdrew ${xlm(d.amount)}`;
    case "freeze_set":
      return d.frozen ? "owner FROZE this agent" : "owner unfroze this agent";
    default:
      return r.name;
  }
}

const esc = (s) =>
  String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);

export function renderHtml({ contract, network, rows, generatedAt }) {
  const sum = summarize(rows);
  const txUrl = (h) => `https://stellar.expert/explorer/${network}/tx/${h}`;
  const cards = Object.entries(sum)
    .map(
      ([a, s]) => `<div class="card"><div class="k">agent</div><div class="mono">${esc(short(a))}</div>
<div class="stats"><span><b>${esc(xlm(s.paid))}</b> XLM paid in ${s.payments}</span><span><b>${s.denied}</b> denied</span><span><b>${s.pending.size}</b> waiting on owner</span>${s.frozen ? '<span class="bad">frozen</span>' : ""}</div>
${Object.entries(s.deniedBy).map(([k, v]) => `<div class="small">${esc(k)}: ${v}</div>`).join("")}</div>`
    )
    .join("");
  const lines = rows
    .map(
      (r) => `<tr class="${esc(r.name)}"><td>${esc(r.ledger)}</td><td>${esc(r.time ?? "")}</td><td class="mono">${esc(short(r.agent))}</td><td>${esc(describe(r))}</td><td><a href="${esc(txUrl(r.tx))}">${esc(r.tx.slice(0, 10))}</a></td></tr>`
    )
    .join("\n");
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>AgentGuard audit</title><style>
body{font:15px/1.5 system-ui,sans-serif;margin:0;background:#f7f6f2;color:#1b1b1b}
main{max-width:1000px;margin:0 auto;padding:32px 20px}
h1{font-size:28px;margin:0 0 4px}.sub{color:#666;margin-bottom:24px}
.mono{font-family:ui-monospace,Menlo,monospace;overflow-wrap:anywhere}.small{font-size:13px;color:#555}
.cards{display:grid;grid-template-columns:repeat(auto-fit,minmax(260px,1fr));gap:12px;margin-bottom:28px}
.card{background:#fff;border:1px solid #e3e1da;border-radius:10px;padding:14px}
.k{font-size:12px;text-transform:uppercase;letter-spacing:.06em;color:#888}
.stats{display:flex;flex-wrap:wrap;gap:12px;margin:8px 0}.bad{color:#b42318;font-weight:600}
table{width:100%;border-collapse:collapse;background:#fff;border:1px solid #e3e1da;border-radius:10px;overflow:hidden}
td,th{padding:8px 10px;border-bottom:1px solid #eee;text-align:left;font-size:14px;vertical-align:top}
th{background:#fafaf7;font-weight:600}
tr.denied td,tr.approval_denied td{background:#fff4f2}tr.cosign_requested td{background:#fffbeb}tr.approved td,tr.paid td{background:#f3fbf5}
tr.freeze_set td{background:#f1f1ff}.wrap{overflow-x:auto}.snap{margin:6px 0 14px;padding:8px 12px;background:#fff8e1;border:1px solid #f0d58c;border-radius:6px;font-size:14px}a{color:#1d4ed8}
</style></head><body><main>
<h1>AgentGuard audit trail</h1>
<div class="sub">Vault <span class="mono">${esc(contract)}</span> on Stellar ${esc(network)}. Rebuilt from on-chain events only.</div>
<div class="snap"><strong>Snapshot taken ${esc(String(generatedAt).slice(0, 16).replace("T", " "))} UTC.</strong> This page is a static copy and does not update. For the live history, run <span class="mono">node audit/audit.mjs --contract ${esc(contract)}</span> or open the vault in the owner console.</div>
<div class="cards">${cards}</div>
<div class="wrap"><table><thead><tr><th>Ledger</th><th>Time (UTC)</th><th>Agent</th><th>Decision</th><th>Tx</th></tr></thead><tbody>
${lines}
</tbody></table></div></main></body></html>`;
}
