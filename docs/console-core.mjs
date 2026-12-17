// AgentGuard owner console, the part that talks to Stellar testnet. Works in the browser
// (docs/console.html passes window.StellarSdk) and in Node (console-core.test runs it live).
// Every write is a real testnet transaction signed by a "signer":
//   - a sandbox key made in this tab (friendbot funded, gone when the tab closes), or
//   - Freighter, for an owner who wants to use their own wallet.

import { collectEvents } from "./events.mjs";

export const RPC_URL = "https://soroban-testnet.stellar.org";
export const FRIENDBOT = "https://friendbot.stellar.org";
// sha256 of target/wasm32v1-none/release/agent_guard.wasm (installed on testnet by scripts/demo.sh)
export const WASM_HASH = "f7169897c93eb492804af68626f82bf3bbd31dac997e3e257dc89df213c1167f";
export const XLM = 10_000_000n;
export const REASONS = { 1: "frozen", 2: "payee not allowed", 3: "over per-payment cap", 4: "over daily limit", 5: "no policy for this agent", 6: "request expired" };

export function makeConsole(S, { rpcUrl = RPC_URL, wasmUrl } = {}) {
  const passphrase = S.Networks.TESTNET;
  const server = new S.rpc.Server(rpcUrl);
  const nativeSac = S.Asset.native().contractId(passphrase);

  const sandboxSigner = (kp = S.Keypair.random()) => ({
    kind: "sandbox",
    publicKey: kp.publicKey(),
    ...S.contract.basicNodeSigner(kp, passphrase),
  });

  const freighterSigner = async (api) => {
    const access = await api.requestAccess();
    if (access.error) throw new Error(`Freighter: ${access.error.message ?? access.error}`);
    return {
      kind: "freighter",
      publicKey: access.address,
      async signTransaction(xdr, opts = {}) {
        const r = await api.signTransaction(xdr, { networkPassphrase: passphrase, address: access.address, ...opts });
        if (r.error) throw new Error(`Freighter: ${r.error.message ?? r.error}`);
        return { signedTxXdr: r.signedTxXdr, signerAddress: r.signerAddress };
      },
    };
  };

  async function fund(publicKey) {
    const r = await fetch(`${FRIENDBOT}/?addr=${publicKey}`);
    if (!r.ok && r.status !== 400) throw new Error(`friendbot ${r.status}`); // 400 = already funded
  }

  // Upload the wasm only if testnet no longer has it (code entries can be archived).
  async function ensureWasm(signer) {
    try {
      await server.getContractWasmByHash(WASM_HASH, "hex");
      return;
    } catch {}
    if (!wasmUrl) throw new Error("contract code not on testnet and no wasm to upload");
    const wasm = new Uint8Array(await (await fetch(wasmUrl)).arrayBuffer());
    await sendOp(signer, S.Operation.uploadContractWasm({ wasm }));
  }

  async function sendOp(signer, op) {
    const acct = await server.getAccount(signer.publicKey);
    let tx = new S.TransactionBuilder(acct, { fee: "1000000", networkPassphrase: passphrase }).addOperation(op).setTimeout(120).build();
    tx = await server.prepareTransaction(tx);
    const { signedTxXdr } = await signer.signTransaction(tx.toXDR(), { networkPassphrase: passphrase });
    const sent = await server.sendTransaction(S.TransactionBuilder.fromXDR(signedTxXdr, passphrase));
    if (sent.status === "ERROR") throw new Error(`send failed: ${sent.errorResult?.result().switch().name ?? "error"}`);
    for (let i = 0; i < 30; i++) {
      const r = await server.getTransaction(sent.hash);
      if (r.status === "SUCCESS") return { hash: sent.hash, value: r.returnValue ? S.scValToNative(r.returnValue) : null };
      if (r.status === "FAILED") throw new Error(`tx failed ${sent.hash}`);
      await new Promise((ok) => setTimeout(ok, 1000));
    }
    throw new Error(`tx not confirmed ${sent.hash}`);
  }

  const clientFor = (contractId, signer) =>
    S.contract.Client.from({ contractId, networkPassphrase: passphrase, rpcUrl, publicKey: signer?.publicKey, signTransaction: signer?.signTransaction });

  // Run one contract method as `signer`; returns { hash, value }.
  async function call(contractId, signer, method, args = {}) {
    const c = await clientFor(contractId, signer);
    const tx = await c[method](args);
    const sent = await tx.signAndSend();
    const hash = sent.sendTransactionResponse?.hash ?? sent.getTransactionResponse?.txHash;
    return { hash, value: plain(sent.result) };
  }

  async function read(contractId, method, args = {}) {
    try {
      const c = await clientFor(contractId, null); // no source: the SDK simulates with a null account
      return plain((await c[method](args)).result);
    } catch {
      return null;
    }
  }

  // Deploy a fresh vault owned by `owner`, fund it from the owner, give `agent` a policy.
  // `token` is any SEP-41 token contract (default native XLM); amounts use 7 decimals like every
  // Stellar Asset Contract, so `depositXlm` reads as whole units of that token.
  async function createVault({ owner, agent, shop, depositXlm = 50n, policy, token = nativeSac, tokenName = "XLM" }) {
    await ensureWasm(owner);
    const deployTx = await S.contract.Client.deploy(
      { owner: owner.publicKey, token },
      { wasmHash: WASM_HASH, networkPassphrase: passphrase, rpcUrl, publicKey: owner.publicKey, signTransaction: owner.signTransaction },
    );
    const sent = await deployTx.signAndSend();
    const contractId = sent.result.options.contractId;
    const steps = [{ what: "deploy vault", hash: sent.sendTransactionResponse?.hash }];
    const sac = await S.contract.Client.from({ contractId: token, networkPassphrase: passphrase, rpcUrl, publicKey: owner.publicKey, signTransaction: owner.signTransaction });
    const dep = await (await sac.transfer({ from: owner.publicKey, to: contractId, amount: depositXlm * XLM })).signAndSend();
    steps.push({ what: `owner deposits ${depositXlm} ${tokenName}`, hash: dep.sendTransactionResponse?.hash });
    const p = policy ?? { per_tx_max: 10n * XLM, daily_limit: 25n * XLM, cosign_above: 5n * XLM, payees: [shop], frozen: false };
    const set = await call(contractId, owner, "set_policy", { agent, policy: p });
    steps.push({ what: "owner sets the agent policy", hash: set.hash });
    return { contractId, steps };
  }

  // Decoded vault events, oldest first: { name, agent, data, ledger, tx }.
  async function events(contractId, startLedger) {
    if (!startLedger) startLedger = Math.max(1, (await server.getLatestLedger()).sequence - 17_000);
    const { rows } = await collectEvents(server.getEvents.bind(server), {
      contractId,
      startLedger,
      decode: (e) => {
        const topics = e.topic.map((t) => S.scValToNative(t));
        return { name: String(topics[0]), agent: topics[1] ? String(topics[1]) : "", data: plain(S.scValToNative(e.value)), ledger: e.ledger, tx: e.txHash };
      },
    });
    return rows;
  }

  return { server, passphrase, nativeSac, sandboxSigner, freighterSigner, fund, call, read, createVault, events, sendOp };
}

// bigints to strings, bytes to hex, Outcome enums to { tag, values }
export function plain(v) {
  if (typeof v === "bigint") return v.toString();
  if (v instanceof Uint8Array) return Array.from(v, (b) => b.toString(16).padStart(2, "0")).join("");
  if (Array.isArray(v)) return v.map(plain);
  if (v && typeof v === "object") return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, plain(x)]));
  return v;
}

// The vault's Outcome as text: "Paid", "Pending #3", "Denied (payee not allowed)".
export function outcomeText(v) {
  if (!v) return "ok";
  const tag = v.tag ?? (typeof v === "string" ? v : Object.keys(v)[0]);
  const val = v.values?.[0] ?? (typeof v === "object" && !v.tag ? Object.values(v)[0] : undefined);
  if (tag === "Pending") return `Pending #${val}`;
  if (tag === "Denied") {
    const code = typeof val === "object" ? Number(val?.tag ? { Frozen: 1, PayeeNotAllowed: 2, OverPerTx: 3, OverDaily: 4, NoPolicy: 5, Expired: 6 }[val.tag] : val) : Number(val);
    return `Denied (${REASONS[code] ?? val})`;
  }
  return String(tag);
}

// Requests asked for but not yet approved, rejected or refused.
// Status of a Request read through the SDK ({ tag: "Pending" }) or the CLI ("Pending").
export function reqStatus(req) {
  const s = req?.status;
  if (!s) return null;
  if (typeof s === "string") return s;
  if (Array.isArray(s)) return String(s[0]);
  return String(s.tag ?? Object.keys(s)[0]);
}

export function pendingRequests(rows) {
  const open = new Map();
  for (const r of rows) {
    if (r.name === "cosign_requested") open.set(String(r.data.id), { id: Number(r.data.id), agent: r.agent, to: r.data.to, amount: r.data.amount, tx: r.tx });
    if (["approved", "rejected", "approval_denied"].includes(r.name)) open.delete(String(r.data.id));
  }
  return [...open.values()];
}

const x = (s) => {
  const v = BigInt(s);
  const w = v / XLM;
  const f = (v % XLM).toString().padStart(7, "0").replace(/0+$/, "");
  return f ? `${w}.${f}` : `${w}`;
};
const sh = (a) => (a && a.length > 12 ? `${a.slice(0, 5)}...${a.slice(-4)}` : a);

export function describe(r, names = {}) {
  const d = r.data ?? {};
  const who = (a) => names[a] ?? sh(a);
  switch (r.name) {
    case "policy_set":
      return `policy set: ${x(d.policy.per_tx_max)} XLM per payment, ${x(d.policy.daily_limit)} per day, co-sign above ${x(d.policy.cosign_above)}`;
    case "paid":
      return `paid ${x(d.amount)} XLM to ${who(d.to)}`;
    case "denied":
      return `DENIED ${x(d.amount)} XLM to ${who(d.to)}: ${REASONS[d.reason] ?? d.reason}`;
    case "cosign_requested":
      return `asks the owner to co-sign #${d.id}: ${x(d.amount)} XLM to ${who(d.to)}`;
    case "approved":
      return `owner approved #${d.id}: ${x(d.amount)} XLM to ${who(d.to)}`;
    case "rejected":
      return `owner rejected #${d.id}`;
    case "approval_denied":
      return `approval of #${d.id} refused by policy: ${REASONS[d.reason] ?? d.reason}`;
    case "freeze_set":
      return d.frozen ? "owner FROZE the agent" : "owner unfroze the agent";
    case "withdrawn":
      return `owner withdrew ${x(d.amount)} XLM`;
    default:
      return r.name;
  }
}
