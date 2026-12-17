import { test } from "node:test";
import assert from "node:assert/strict";
import { describe, renderHtml, summarize, xlm } from "./lib.mjs";

const A = "GBP5QVX4PIFLFBDCCN37KNC45QKNIHGSRFNMOBZLS3LVMFIVJUAITO5M";
const SHOP = "GA36M4F67LYBBL7XKPNAU2GVUQZAUD4BYVGQ7CCGIAE2MJTOKL6JPK6N";
const row = (name, data) => ({ name, agent: A, data, ledger: 1, time: "t", tx: "abcdef0123456789" });

test("xlm formats stroops", () => {
  assert.equal(xlm(10_000_000n), "1");
  assert.equal(xlm(15_000_000n), "1.5");
  assert.equal(xlm(1n), "0.0000001");
  assert.equal(xlm(0n), "0");
});

test("summary counts paid, denied and pending", () => {
  const rows = [
    row("paid", { to: SHOP, amount: 20_000_000n, spent_today: 20_000_000n }),
    row("denied", { to: SHOP, amount: 1n, reason: 2 }),
    row("denied", { to: SHOP, amount: 1n, reason: 4 }),
    row("cosign_requested", { id: 1n, to: SHOP, amount: 50_000_000n }),
    row("cosign_requested", { id: 2n, to: SHOP, amount: 50_000_000n }),
    row("approved", { id: 1n, to: SHOP, amount: 50_000_000n }),
    row("rejected", { id: 2n }),
    row("freeze_set", { frozen: true }),
    row("cosign_requested", { id: 3n, to: SHOP, amount: 50_000_000n }),
    row("approval_denied", { id: 3n, reason: 6 }),
    { ...row("withdrawn", { amount: 10n }), agent: "GOWNER" },
  ];
  const s = summarize(rows)[A];
  assert.equal(s.paid, 70_000_000n);
  assert.equal(s.payments, 2);
  assert.equal(s.denied, 3);
  assert.equal(s.pending.size, 0);
  assert.equal(s.frozen, true);
  assert.deepEqual(s.deniedBy, { "payee not allowed": 1, "over daily limit": 1, "request expired": 1 });
  assert.equal(summarize(rows).GOWNER, undefined);
});

test("describe names the denial reason", () => {
  assert.match(describe(row("denied", { to: SHOP, amount: 10n, reason: 3 })), /over per-payment cap/);
});

test("html escapes untrusted values", () => {
  const html = renderHtml({ contract: "<x>", network: "testnet", rows: [], generatedAt: "now" });
  assert.ok(html.includes("&lt;x&gt;"));
  assert.ok(!html.includes("<x>"));
});
