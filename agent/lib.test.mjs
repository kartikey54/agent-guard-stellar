import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  checkProof, decodePayment, decodePaymentResponse, encodePayment, newNonce, parseInvoke, paymentRequired, plain, toStroops,
} from "./lib.mjs";
import { startPaywall } from "./paywall.mjs";

const H = "a".repeat(64);
const SHOP = "GSHOP";

test("toStroops handles whole and fractional XLM and rejects junk", () => {
  assert.equal(toStroops("1"), 10_000_000n);
  assert.equal(toStroops("0.5"), 5_000_000n);
  assert.throws(() => toStroops("1e3"));
  assert.throws(() => toStroops("0.123456789"));
});

test("parseInvoke reads every outcome the vault can return", () => {
  const err = `Signing transaction: ${H}\n`;
  assert.deepEqual(parseInvoke('"Paid"\n', err), { outcome: "Paid", tx: H });
  assert.deepEqual(parseInvoke('{"Pending":3}\n', err), { outcome: "Pending", id: 3, tx: H });
  assert.deepEqual(parseInvoke('{"Denied":2}\n', err), {
    outcome: "Denied",
    reason: 2,
    reasonText: "payee not allowed",
    tx: H,
  });
  assert.equal(parseInvoke("", "error: account not found").outcome, "Error");
});

const N = "b".repeat(64);

test("checkProof needs a paid or approved event to the right payee, exact price, right reference", () => {
  const rows = [
    { name: "denied", tx: H, agent: "GA", data: { to: SHOP, amount: "10000000", memo: N } },
    { name: "paid", tx: H, agent: "GA", data: { to: SHOP, amount: "10000000", memo: N } },
  ];
  assert.deepEqual(checkProof(rows, { tx: H, payTo: SHOP, price: 10_000_000n, nonce: N }), { ok: true, event: "paid", payer: "GA" });
  assert.equal(checkProof(rows, { tx: H, payTo: SHOP, price: 20_000_000n, nonce: N }).ok, false, "too little");
  assert.equal(checkProof(rows, { tx: H, payTo: SHOP, price: 1n, nonce: N }).ok, false, "a bigger payment for another item is not this one");
  assert.equal(checkProof(rows, { tx: H, payTo: "GOTHER", price: 10_000_000n, nonce: N }).ok, false);
  assert.equal(checkProof(rows, { tx: H, payTo: SHOP, price: 10_000_000n, nonce: "c".repeat(64) }).ok, false, "other offer");
  assert.equal(checkProof(rows, { tx: H, payTo: SHOP, price: 10_000_000n, nonce: N, used: new Set([H]) }).ok, false);
  assert.equal(checkProof(rows, { tx: "nope", payTo: SHOP, price: 1n, nonce: N }).ok, false);
  const approved = [{ name: "approved", tx: H, agent: "GA", data: { to: SHOP, amount: "80000000", id: "1", memo: N } }];
  assert.equal(checkProof(approved, { tx: H, payTo: SHOP, price: 80_000_000n, nonce: N }).ok, true);
});

test("a denied event is never accepted as payment", () => {
  const rows = [{ name: "denied", tx: H, data: { to: SHOP, amount: "10000000", memo: N } }];
  assert.equal(checkProof(rows, { tx: H, payTo: SHOP, price: 10_000_000n, nonce: N }).ok, false);
});

test("402 body, X-PAYMENT and X-PAYMENT-RESPONSE follow x402 v1 shapes", () => {
  const nonce = newNonce();
  assert.match(nonce, /^[0-9a-f]{64}$/);
  const b = paymentRequired({ resource: "/r", description: "d", payTo: SHOP, price: 5n, asset: "C", vault: "V", nonce });
  assert.equal(b.x402Version, 1);
  const a = b.accepts[0];
  for (const k of ["scheme", "network", "maxAmountRequired", "resource", "description", "mimeType", "payTo", "maxTimeoutSeconds", "asset"])
    assert.ok(k in a, k);
  assert.equal(a.maxAmountRequired, "5");
  assert.equal(a.extra.nonce, nonce);
  assert.deepEqual(decodePayment(encodePayment({ tx: H, nonce })), { tx: H, nonce });
  const V = "C" + "B".repeat(55);
  assert.deepEqual(decodePayment(encodePayment({ tx: H, nonce, vault: V })), { tx: H, nonce, vault: V });
  assert.deepEqual(decodePayment(encodePayment({ tx: H, nonce, vault: "not-a-contract" })), { tx: H, nonce });
  assert.equal(decodePayment("not base64 json"), null);
  assert.equal(decodePayment(Buffer.from(JSON.stringify({ x402Version: 1, scheme: "exact", network: "base" })).toString("base64")), null);
});

test("plain turns bigints and bytes into JSON-safe values", () => {
  assert.deepEqual(plain({ a: 5n, m: new Uint8Array([0, 255]), l: [1n] }), { a: "5", m: "00ff", l: ["1"] });
});

test("paywall: pays once per offer, rejects replays after a restart and cross-resource proofs", async () => {
  const usedFile = join(mkdtempSync(join(tmpdir(), "ag-")), "used.json");
  let chain = [];
  const fetchEvents = async (_v, tx) => chain.filter((r) => r.tx === tx);
  const cfg = { vault: "V", asset: "C", shop: SHOP, attacker: "GBAD", usedFile, fetchEvents };
  let pw = await startPaywall(cfg);
  try {
    const offer = await (await fetch(pw.url + "/api/dataset")).json();
    const a = offer.accepts[0];
    // the agent pays 8 XLM for the dataset with the nonce as reference
    chain = [{ name: "approved", tx: H, agent: "GA", data: { to: SHOP, amount: a.maxAmountRequired, memo: a.extra.nonce } }];
    // that proof cannot buy the 1 XLM weather resource
    const w = (await (await fetch(pw.url + "/api/weather")).json()).accepts[0];
    const cross = await fetch(pw.url + "/api/weather", { headers: { "x-payment": encodePayment({ tx: H, nonce: w.extra.nonce }) } });
    assert.equal(cross.status, 402);
    const ok = await fetch(pw.url + "/api/dataset", { headers: { "x-payment": encodePayment({ tx: H, nonce: a.extra.nonce }) } });
    assert.equal(ok.status, 200);
    assert.deepEqual(decodePaymentResponse(ok.headers.get("x-payment-response")), { success: true, transaction: H, network: "stellar-testnet", payer: "GA" });
    pw.close();
    // restart: the used proof stays used
    pw = await startPaywall(cfg);
    const again = (await (await fetch(pw.url + "/api/dataset")).json()).accepts[0];
    chain[0].data.memo = again.extra.nonce;
    const replay = await fetch(pw.url + "/api/dataset", { headers: { "x-payment": encodePayment({ tx: H, nonce: again.extra.nonce }) } });
    assert.equal(replay.status, 402);
    assert.equal((await replay.json()).error, "proof already used");
  } finally {
    pw.close();
  }
});
