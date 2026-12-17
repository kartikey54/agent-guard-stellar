// collectEvents must follow the RPC cursor to the chain tip: Stellar RPC scans a bounded ledger
// window per getEvents call, so early pages can be empty while later ledgers hold events.
import { test } from "node:test";
import assert from "node:assert/strict";
import { collectEvents, cursorLedger } from "../docs/events.mjs";

const cur = (ledger) => `${((BigInt(ledger) << 32n) | 0xffffffffn).toString().padStart(19, "0")}-4294967295`;

// A fake RPC holding events at the given ledgers; each call scans at most `window` ledgers.
function fakeRpc(eventLedgers, { latest, window }) {
  const calls = [];
  const getEvents = async (req) => {
    calls.push(req);
    const from = req.cursor ? cursorLedger(req.cursor) + 1 : req.startLedger;
    const to = Math.min(latest, from + window - 1);
    const hits = eventLedgers.filter((l) => l >= from && l <= to).slice(0, req.limit);
    const last = hits.length === req.limit ? hits[hits.length - 1] : to;
    return { events: hits.map((l) => ({ ledger: l })), cursor: cur(last), latestLedger: latest };
  };
  return { getEvents, calls };
}

test("cursorLedger decodes the ledger from a real testnet cursor", () => {
  assert.equal(cursorLedger("0027017891207446527-4294967295"), 6290592);
  assert.ok(Number.isNaN(cursorLedger("nonsense")));
});

test("keeps reading past empty pages until the cursor reaches the latest ledger", async () => {
  const rpc = fakeRpc([9_500, 9_600, 9_990], { latest: 10_000, window: 1_000 });
  const { rows, complete } = await collectEvents(rpc.getEvents, { contractId: "C", startLedger: 1, decode: (e) => e.ledger });
  assert.deepEqual(rows, [9_500, 9_600, 9_990]);
  assert.equal(complete, true);
  assert.equal(rpc.calls.length, 10); // nine empty windows, then the one with events
  assert.equal(rpc.calls[0].startLedger, 1);
  assert.ok(rpc.calls[1].cursor && rpc.calls[1].startLedger === undefined);
});

test("follows full pages inside one window", async () => {
  const ledgers = Array.from({ length: 450 }, (_, i) => 100 + i);
  const rpc = fakeRpc(ledgers, { latest: 1_000, window: 5_000 });
  const { rows } = await collectEvents(rpc.getEvents, { contractId: "C", startLedger: 1, decode: (e) => e.ledger });
  assert.equal(rows.length, 450);
});

test("reports incomplete when it hits maxPages", async () => {
  const rpc = fakeRpc([9_990], { latest: 10_000, window: 100 });
  const { rows, complete } = await collectEvents(rpc.getEvents, { contractId: "C", startLedger: 1, maxPages: 5 });
  assert.equal(complete, false);
  assert.equal(rows.length, 0);
});

test("stops when the RPC returns no cursor", async () => {
  const { rows, complete } = await collectEvents(async () => ({ events: [{ ledger: 5 }] }), { contractId: "C", startLedger: 1 });
  assert.equal(rows.length, 1);
  assert.equal(complete, true);
});
