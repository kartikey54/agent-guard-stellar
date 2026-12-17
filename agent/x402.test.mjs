import test from "node:test";
import assert from "node:assert/strict";
import { startPaywall } from "./paywall.mjs";
import { paidFetch } from "./x402.mjs";

const H = "d".repeat(64);

test("paidFetch: 402 -> pay with the nonce -> retry -> 200 with a receipt; Denied stops", async () => {
  let chain = [];
  const pw = await startPaywall({ vault: "V", asset: "C", shop: "GSHOP", attacker: "GBAD", fetchEvents: async (_v, tx) => chain.filter((r) => r.tx === tx) });
  try {
    const calls = [];
    const pay = async ({ to, amountStroops, reference }) => {
      calls.push({ to, amountStroops, reference });
      if (to === "GBAD") return { outcome: "Denied", reason: 2, tx: "e".repeat(64) };
      chain.push({ name: "paid", tx: H, agent: "GA", data: { to, amount: String(amountStroops), memo: reference } });
      return { outcome: "Paid", tx: H };
    };
    const ok = await paidFetch(pw.url + "/api/weather", { pay });
    assert.equal(ok.status, 200);
    assert.equal(ok.receipt.transaction, H);
    assert.match(calls[0].reference, /^[0-9a-f]{64}$/);
    const bad = await paidFetch(pw.url + "/api/report", { pay });
    assert.equal(bad.status, 402);
    assert.equal(bad.payment.outcome, "Denied");
  } finally {
    pw.close();
  }
});
