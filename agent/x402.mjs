// An x402 client for the agentguard-vault scheme: GET, and on 402 pay through the vault
// with the offer's nonce as reference, then retry with X-PAYMENT. The vault decides.
import { NETWORK, SCHEME, decodePaymentResponse, encodePayment } from "./lib.mjs";

export async function paidFetch(url, { pay, waitForCosign, vault, fetchImpl = fetch } = {}) {
  const first = await fetchImpl(url);
  if (first.status !== 402) return { status: first.status, body: await first.json().catch(() => null) };
  const offer = await first.json();
  const a = offer.accepts?.find((x) => x.scheme === SCHEME && x.network === NETWORK);
  if (!a) return { status: 402, outcome: "Unsupported", detail: "no agentguard-vault offer in the 402 body", offer };
  let p = await pay({ to: a.payTo, amountStroops: a.maxAmountRequired, reference: a.extra?.nonce });
  if (p.outcome === "Pending" && waitForCosign) p = await waitForCosign(p.id);
  if (p.outcome !== "Paid") return { status: 402, payment: p, offer: a };
  const res = await fetchImpl(url, { headers: { "x-payment": encodePayment({ tx: p.tx, nonce: a.extra?.nonce, vault }) } });
  return {
    status: res.status,
    body: await res.json().catch(() => null),
    payment: p,
    receipt: decodePaymentResponse(res.headers.get("x-payment-response")),
  };
}
