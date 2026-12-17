import test from "node:test";
import assert from "node:assert/strict";
import { checkProof, parseInvoke, paymentRequired, toStroops } from "./lib.mjs";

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

test("checkProof accepts a paid or approved event to the right payee for enough", () => {
  const rows = [
    { name: "denied", tx: H, data: { to: SHOP, amount: "10000000" } },
    { name: "paid", tx: H, data: { to: SHOP, amount: "10000000" } },
  ];
  assert.equal(checkProof(rows, { tx: H, payTo: SHOP, price: 10_000_000n }).ok, true);
  assert.equal(checkProof(rows, { tx: H, payTo: SHOP, price: 20_000_000n }).ok, false);
  assert.equal(checkProof(rows, { tx: H, payTo: "GOTHER", price: 1n }).ok, false);
  assert.equal(checkProof(rows, { tx: H, payTo: SHOP, price: 1n, used: new Set([H]) }).ok, false);
  assert.equal(checkProof(rows, { tx: "nope", payTo: SHOP, price: 1n }).ok, false);
  const approved = [{ name: "approved", tx: H, data: { to: SHOP, amount: "80000000", id: "1" } }];
  assert.equal(checkProof(approved, { tx: H, payTo: SHOP, price: 80_000_000n }).ok, true);
});

test("a denied event is never accepted as payment", () => {
  const rows = [{ name: "denied", tx: H, data: { to: SHOP, amount: "10000000" } }];
  assert.equal(checkProof(rows, { tx: H, payTo: SHOP, price: 1n }).ok, false);
});

test("paymentRequired looks like an x402 body", () => {
  const b = paymentRequired({ resource: "/r", description: "d", payTo: SHOP, price: 5n, asset: "C", vault: "V" });
  assert.equal(b.x402Version, 1);
  assert.equal(b.accepts[0].payTo, SHOP);
  assert.equal(b.accepts[0].maxAmountRequired, "5");
});
