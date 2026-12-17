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

test("paywall keeps a bounded number of unpaid offers", async () => {
  const pw = await startPaywall({ vault: "V", asset: "C", shop: "GSHOP", attacker: "GBAD", maxOffers: 5, fetchEvents: async () => [] });
  try {
    for (let i = 0; i < 12; i++) assert.equal((await fetch(`${pw.url}/api/weather`)).status, 402);
    assert.equal(pw.openOffers(), 5);
  } finally {
    pw.close();
  }
});

test("paywall accepts any vault running the AgentGuard code, and only those", async () => {
  const OTHER = "C" + "B".repeat(55);
  const FAKE = "C" + "F".repeat(55);
  const WRONG_TOKEN = "C" + "D".repeat(55);
  const infos = { [OTHER]: { wasmHash: "aa", token: "C" }, [FAKE]: { wasmHash: "bb", token: "C" }, [WRONG_TOKEN]: { wasmHash: "aa", token: "USDC" } };
  const chain = [];
  const seen = [];
  const pw = await startPaywall({
    vault: "V",
    asset: "C",
    shop: "GSHOP",
    attacker: "GBAD",
    wasmHash: "aa",
    vaultInfo: async (id) => infos[id] ?? null,
    fetchEvents: async (v, tx) => (seen.push(v), chain.filter((r) => r.vault === v && r.tx === tx)),
  });
  try {
    let n = 0;
    const payFrom = (vault) => async ({ to, amountStroops, reference }) => {
      const tx = String(++n).padStart(64, "0");
      chain.push({ vault, name: "paid", tx, agent: "GA", data: { to, amount: String(amountStroops), memo: reference } });
      return { outcome: "Paid", tx };
    };
    const offer = await (await fetch(pw.url + "/api/weather")).json();
    assert.equal(offer.accepts[0].extra.vaultWasmHash, "aa");
    assert.equal((await paidFetch(pw.url + "/api/weather", { pay: payFrom(OTHER), vault: OTHER })).status, 200);
    const fake = await paidFetch(pw.url + "/api/weather", { pay: payFrom(FAKE), vault: FAKE });
    assert.equal(fake.status, 402);
    assert.match(fake.body.error, /not an AgentGuard vault/);
    const wrong = await paidFetch(pw.url + "/api/weather", { pay: payFrom(WRONG_TOKEN), vault: WRONG_TOKEN });
    assert.match(wrong.body.error, /different token/);
    assert.deepEqual(seen, [OTHER]); // events are never read from a vault that failed the code check
  } finally {
    pw.close();
  }
});

test("without wasmHash the paywall only trusts its own vault", async () => {
  const pw = await startPaywall({ vault: "V", asset: "C", shop: "GSHOP", attacker: "GBAD", fetchEvents: async () => [] });
  try {
    const pay = async () => ({ outcome: "Paid", tx: "1".repeat(64) });
    const r = await paidFetch(pw.url + "/api/weather", { pay, vault: "C" + "B".repeat(55) });
    assert.equal(r.status, 402);
    assert.match(r.body.error, /only accepts its own vault/);
  } finally {
    pw.close();
  }
});
