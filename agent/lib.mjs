// Pure helpers for the agent demo. No network calls, so they are unit tested.

export const REASONS = {
  1: "frozen",
  2: "payee not allowed",
  3: "over per-payment cap",
  4: "over daily limit",
  5: "no policy for this agent",
  6: "request expired",
};

export const STROOPS = 10_000_000n;

export function toStroops(xlm) {
  const [w, f = ""] = String(xlm).split(".");
  if (!/^\d+$/.test(w) || !/^\d*$/.test(f) || f.length > 7) throw new Error(`bad amount: ${xlm}`);
  return BigInt(w) * STROOPS + BigInt(f.padEnd(7, "0"));
}

// Read the result of `stellar contract invoke ... -- pay ...`.
// The CLI prints the return value as the last stdout line ("Paid", {"Pending":3}, {"Denied":2})
// and the tx hash on stderr ("Signing transaction: <hash>").
export function parseInvoke(stdout, stderr = "") {
  const lines = stdout.trim().split("\n").filter(Boolean);
  const last = lines[lines.length - 1] ?? "";
  const tx = (stderr.match(/Signing transaction: ([0-9a-f]{64})/) ?? stdout.match(/\b([0-9a-f]{64})\b/))?.[1] ?? null;
  let v;
  try {
    v = JSON.parse(last);
  } catch {
    return { outcome: "Error", detail: last || stderr.trim().split("\n").pop(), tx };
  }
  if (v === "Paid") return { outcome: "Paid", tx };
  if (v && typeof v === "object" && "Pending" in v) return { outcome: "Pending", id: Number(v.Pending), tx };
  if (v && typeof v === "object" && "Denied" in v)
    return { outcome: "Denied", reason: Number(v.Denied), reasonText: REASONS[v.Denied] ?? "unknown", tx };
  return { outcome: "Error", detail: last, tx };
}

// The paywall's check: does this transaction carry a vault event that paid
// `payTo` at least `price` stroops? `rows` are decoded vault events (see audit/).
export function checkProof(rows, { tx, payTo, price, used = new Set() }) {
  if (!/^[0-9a-f]{64}$/.test(tx ?? "")) return { ok: false, why: "no payment proof" };
  if (used.has(tx)) return { ok: false, why: "proof already used" };
  const hit = rows.find(
    (r) =>
      r.tx === tx &&
      (r.name === "paid" || r.name === "approved") &&
      r.data?.to === payTo &&
      BigInt(r.data.amount) >= BigInt(price),
  );
  return hit ? { ok: true, event: hit.name } : { ok: false, why: "no matching vault payment in that transaction" };
}

// Build an x402-style 402 body. The flow is the same as x402 (402, pay, retry with
// proof), but the proof is the hash of a vault transaction, checked against chain events.
export function paymentRequired({ resource, description, payTo, price, asset, vault }) {
  return {
    x402Version: 1,
    error: "payment required",
    accepts: [
      {
        scheme: "agentguard-vault-tx",
        network: "stellar-testnet",
        maxAmountRequired: String(price),
        resource,
        description,
        payTo,
        asset,
        extra: { vault, proofHeader: "X-PAYMENT", proof: "hash of the vault transaction that paid payTo" },
      },
    ],
  };
}
