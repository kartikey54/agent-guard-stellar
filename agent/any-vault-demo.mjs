#!/usr/bin/env node
// Live check on testnet, priced in USDC: a seller accepts payment from a brand-new vault it has
// never seen, because that vault runs the published AgentGuard code and holds the token the seller
// prices in. The vault holds testnet USDC (Circle's testnet issuer, bought on the testnet DEX with
// friendbot XLM). Keys are sandbox keys made here and thrown away.
// Writes deployments/any-vault-testnet.md.
import * as S from "@stellar/stellar-sdk";
import { readFileSync, writeFileSync } from "node:fs";
import { makeConsole, WASM_HASH, outcomeText } from "../docs/console-core.mjs";
import { encodePayment } from "./lib.mjs";
import { startPaywall } from "./paywall.mjs";

const USDC = new S.Asset("USDC", "GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5"); // Circle testnet USDC
const root = new URL("..", import.meta.url).pathname;
const dep = JSON.parse(readFileSync(`${root}deployments/testnet.json`, "utf8"));
const link = (h) => `https://stellar.expert/explorer/testnet/tx/${h}`;
const c = makeConsole(S);
const horizon = new S.Horizon.Server("https://horizon-testnet.stellar.org");
const usdcSac = USDC.contractId(c.passphrase);

// Classic operations (trustline, DEX swap) go through Horizon.
async function classic(kp, ...ops) {
  const acct = await horizon.loadAccount(kp.publicKey());
  const b = new S.TransactionBuilder(acct, { fee: "10000", networkPassphrase: c.passphrase });
  for (const op of ops) b.addOperation(op);
  const tx = b.setTimeout(120).build();
  tx.sign(kp);
  return (await horizon.submitTransaction(tx)).hash;
}
const usdcBalance = async (g) => (await horizon.loadAccount(g)).balances.find((b) => b.asset_code === "USDC" && b.asset_issuer === USDC.getIssuer())?.balance;

const ownerKp = S.Keypair.random(), agentKp = S.Keypair.random(), shopKp = S.Keypair.random();
const owner = c.sandboxSigner(ownerKp), agent = c.sandboxSigner(agentKp), shop = shopKp.publicKey();
await Promise.all([ownerKp, agentKp, shopKp].map((k) => c.fund(k.publicKey())));
const lines = [`# Any AgentGuard vault can pay, in USDC (testnet, ${new Date().toISOString().slice(0, 10)})`, ""];
lines.push(`Produced by \`node agent/any-vault-demo.mjs\`. Every key here was made for this run and thrown away.`, "");
lines.push(`- Seller prices in testnet USDC (\`${usdcSac}\`) and accepts any vault whose code hash is \`${WASM_HASH}\`. Its reference vault is \`${dep.contract}\`; the paying vault below is not that one.`);
const buy = await classic(
  ownerKp,
  S.Operation.changeTrust({ asset: USDC }),
  S.Operation.pathPaymentStrictSend({ sendAsset: S.Asset.native(), sendAmount: "100", destination: ownerKp.publicKey(), destAsset: USDC, destMin: "60", path: [] }),
);
lines.push(`- owner adds a USDC trustline and buys testnet USDC on the testnet DEX: ${link(buy)}`);
lines.push(`- shop adds a USDC trustline: ${link(await classic(shopKp, S.Operation.changeTrust({ asset: USDC })))}`);
const { contractId, steps } = await c.createVault({ owner, agent: agentKp.publicKey(), shop, token: usdcSac, tokenName: "USDC" });
lines.push(`- new vault \`${contractId}\`, token USDC, policy 10 USDC per payment, 25 per day, co-sign above 5, payees = [shop]`);
for (const s of steps) lines.push(`- ${s.what}: ${link(s.hash)}`);

const pw = await startPaywall({ vault: dep.contract, asset: usdcSac, shop, attacker: dep.not_allowed, wasmHash: WASM_HASH });
const offerFor = async (path) => (await (await fetch(pw.url + path)).json()).accepts[0];
const payFor = (offer) => c.call(contractId, agent, "pay_ref", { agent: agentKp.publicKey(), to: offer.payTo, amount: BigInt(offer.maxAmountRequired), memo: Buffer.from(offer.extra.nonce, "hex") });
const proof = (tx, nonce, vault = contractId) => ({ headers: { "x-payment": encodePayment({ tx, nonce, vault }) } });
try {
  const before = await usdcBalance(shop);
  const offer = await offerFor("/api/weather");
  lines.push(`- GET /api/weather -> 402: 1 USDC to the shop, nonce ${offer.extra.nonce.slice(0, 8)}..., vaultWasmHash ${offer.extra.vaultWasmHash.slice(0, 8)}...`);
  const paid = await payFor(offer);
  lines.push(`- agent calls pay_ref on its vault -> ${outcomeText(paid.value)}: ${link(paid.hash)}`);
  const res = await fetch(pw.url + "/api/weather", proof(paid.hash, offer.extra.nonce));
  lines.push(`- retry with X-PAYMENT naming the new vault -> HTTP ${res.status}${res.headers.get("x-payment-response") ? ", X-PAYMENT-RESPONSE set" : ""}; shop USDC ${before} -> ${await usdcBalance(shop)}`);
  const replay = await fetch(pw.url + "/api/weather", proof(paid.hash, offer.extra.nonce));
  lines.push(`- same proof again -> HTTP ${replay.status} (${(await replay.json()).error})`);
  const bad = await offerFor("/api/report");
  const denied = await payFor(bad);
  lines.push(`- /api/report asks for 4 USDC to an address not on the policy; the vault answers ${outcomeText(denied.value)}: ${link(denied.hash)}`);
  const fresh = await offerFor("/api/weather");
  const fake = await fetch(pw.url + "/api/weather", proof(paid.hash, fresh.extra.nonce, usdcSac));
  lines.push(`- a proof that names a contract which is not an AgentGuard vault (the USDC token contract) -> HTTP ${fake.status} (${(await fake.json()).error})`);
} finally {
  pw.close();
}
const out = lines.join("\n") + "\n";
writeFileSync(`${root}deployments/any-vault-testnet.md`, out);
console.log(out);
