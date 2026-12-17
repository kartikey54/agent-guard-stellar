#!/usr/bin/env node
// Live check of the owner console logic (docs/console-core.mjs) on testnet, with sandbox keys
// made here and thrown away: create a vault, pay, get denied, ask for co-sign, approve, freeze.
import * as S from "@stellar/stellar-sdk";
import { describe, makeConsole, outcomeText, pendingRequests, XLM } from "../docs/console-core.mjs";

const c = makeConsole(S);
const owner = c.sandboxSigner(), agent = c.sandboxSigner(), shop = c.sandboxSigner();
const stranger = S.Keypair.random().publicKey();
await Promise.all([owner, agent, shop].map((k) => c.fund(k.publicKey)));
const start = (await c.server.getLatestLedger()).sequence;
const { contractId, steps } = await c.createVault({ owner, agent: agent.publicKey, shop: shop.publicKey });
for (const s of steps) console.log(`${s.what.padEnd(30)} ${s.hash}`);
console.log("vault", contractId);
const pay = async (to, xlm) => {
  const r = await c.call(contractId, agent, "pay", { agent: agent.publicKey, to, amount: BigInt(xlm) * XLM });
  console.log(`pay ${xlm} -> ${outcomeText(r.value)}  ${r.hash}`);
  return r;
};
await pay(shop.publicKey, 1);
await pay(stranger, 4);
await pay(shop.publicKey, 8);
let rows = await c.events(contractId, start);
const open = pendingRequests(rows);
console.log("pending", open.map((p) => p.id));
const ap = await c.call(contractId, owner, "approve", { id: BigInt(open[0].id) });
console.log(`approve #${open[0].id} -> ${outcomeText(ap.value)}  ${ap.hash}`);
const fr = await c.call(contractId, owner, "set_frozen", { agent: agent.publicKey, frozen: true });
console.log(`freeze ${fr.hash}`);
await pay(shop.publicKey, 1);
console.log("policy", JSON.stringify(await c.read(contractId, "policy", { agent: agent.publicKey })));
rows = await c.events(contractId, start);
for (const r of rows) console.log("  ", describe(r, { [shop.publicKey]: "shop" }));
