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

export const SCHEME = "agentguard-vault";
export const NETWORK = "stellar-testnet";
const HEX64 = /^[0-9a-f]{64}$/;

// A fresh 32-byte nonce (hex). The seller puts it in the 402 body; the agent passes it to
// pay_ref as the payment reference, so the vault event names exactly one purchase.
export function newNonce() {
  return Array.from(crypto.getRandomValues(new Uint8Array(32)), (b) => b.toString(16).padStart(2, "0")).join("");
}

// The seller's check. A proof is good only if the vault transaction carries a `paid` or
// `approved` event that pays `payTo` exactly `price`, with the reference set to the nonce
// this seller issued for this resource, and the transaction was not used before.
// `rows` are decoded vault events (see audit/), `data.memo` is hex.
export function checkProof(rows, { tx, payTo, price, nonce, used = new Set() }) {
  if (!HEX64.test(tx ?? "")) return { ok: false, why: "no payment proof" };
  if (!HEX64.test(nonce ?? "")) return { ok: false, why: "unknown or expired nonce" };
  if (used.has(tx)) return { ok: false, why: "proof already used" };
  const hit = rows.find(
    (r) =>
      r.tx === tx &&
      (r.name === "paid" || r.name === "approved") &&
      r.data?.to === payTo &&
      BigInt(r.data.amount) === BigInt(price) &&
      r.data?.memo === nonce,
  );
  return hit
    ? { ok: true, event: hit.name, payer: hit.agent }
    : { ok: false, why: "no vault payment in that transaction matches this offer (payee, amount, reference)" };
}

// x402 v1 message shapes (402 body, X-PAYMENT, X-PAYMENT-RESPONSE) with a custom scheme:
// the payer is an AgentGuard vault and the proof is the vault transaction plus the nonce.
export function paymentRequired({ resource, description, payTo, price, asset, vault, wasmHash, nonce, error = "X-PAYMENT header is required" }) {
  return {
    x402Version: 1,
    error,
    accepts: [
      {
        scheme: SCHEME,
        network: NETWORK,
        maxAmountRequired: String(price),
        resource,
        description,
        mimeType: "application/json",
        payTo,
        maxTimeoutSeconds: 86400,
        asset,
        extra: { vault, ...(wasmHash ? { vaultWasmHash: wasmHash } : {}), nonce, how: "call pay_ref(agent, payTo, maxAmountRequired, nonce) on the vault, then retry with X-PAYMENT" },
      },
    ],
  };
}

// Should a seller trust events from this vault? Only if it runs the published AgentGuard code
// (so its events mean what this checker thinks) and holds the token the seller prices in.
export function acceptVault(info, { wasmHash, asset }) {
  if (!info) return { ok: false, why: "could not read the paying vault" };
  if (info.wasmHash !== wasmHash) return { ok: false, why: "paying contract is not an AgentGuard vault (code hash differs)" };
  if (info.token !== asset) return { ok: false, why: "paying vault holds a different token than this offer" };
  return { ok: true };
}

const b64 = (o) => Buffer.from(JSON.stringify(o)).toString("base64");
const unb64 = (s) => JSON.parse(Buffer.from(String(s), "base64").toString("utf8"));

// `vault` names the paying vault. A seller that accepts any AgentGuard vault (not one pinned
// address) reads it from here and checks the vault's code before trusting its events.
export function encodePayment({ tx, nonce, vault }) {
  return b64({ x402Version: 1, scheme: SCHEME, network: NETWORK, payload: { transaction: tx, nonce, ...(vault ? { vault } : {}) } });
}

export function decodePayment(header) {
  try {
    const p = unb64(header);
    if (p?.x402Version !== 1 || p.scheme !== SCHEME || p.network !== NETWORK) return null;
    const vault = /^C[A-Z2-7]{55}$/.test(p.payload?.vault ?? "") ? p.payload.vault : undefined;
    return { tx: String(p.payload?.transaction ?? ""), nonce: String(p.payload?.nonce ?? ""), ...(vault ? { vault } : {}) };
  } catch {
    return null;
  }
}

export function encodePaymentResponse({ tx, payer }) {
  return b64({ success: true, transaction: tx, network: NETWORK, payer });
}

export function decodePaymentResponse(header) {
  try {
    return unb64(header);
  } catch {
    return null;
  }
}

// Turn scValToNative output into plain JSON: bigints to strings, bytes to hex.
export function plain(v) {
  if (typeof v === "bigint") return v.toString();
  if (v instanceof Uint8Array) return Buffer.from(v).toString("hex");
  if (Array.isArray(v)) return v.map(plain);
  if (v && typeof v === "object") return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, plain(x)]));
  return v;
}
