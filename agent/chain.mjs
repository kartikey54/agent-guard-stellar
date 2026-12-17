// Talk to the vault on testnet. Signing goes through the stellar CLI, so keys stay
// in the OS keychain (`stellar keys generate --secure-store`) and never touch this process.

import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { promisify } from "node:util";
import { createHash } from "node:crypto";
import { contract as sorobanContract, Networks, rpc, scValToNative } from "@stellar/stellar-sdk";
import { parseInvoke, plain, toStroops } from "./lib.mjs";
import { collectEvents } from "../docs/events.mjs";

const execFileP = promisify(execFile);
// The stellar CLI looks for a project-local .stellar/ in its working directory; the demo keeps
// its identities there, so run it from the repo root whichever directory this process starts in.
const ROOT = new URL("..", import.meta.url).pathname;
const run = (cmd, args, opts = {}) => execFileP(cmd, args, { cwd: existsSync(`${ROOT}.stellar`) ? ROOT : undefined, ...opts });
const STELLAR = process.env.STELLAR ?? "stellar";
export const RPC_URL = process.env.RPC_URL ?? "https://soroban-testnet.stellar.org";
const server = new rpc.Server(RPC_URL);

export async function address(identity) {
  const { stdout } = await run(STELLAR, ["keys", "address", identity]);
  return stdout.trim();
}

export async function ensureIdentity(identity) {
  try {
    return await address(identity);
  } catch {
    await run(STELLAR, ["keys", "generate", identity, "--secure-store", "--network", "testnet"]);
    const g = await address(identity);
    await fetch(`https://friendbot.stellar.org/?addr=${g}`).catch(() => {});
    return g;
  }
}

export async function invoke(contract, source, args) {
  try {
    const { stdout, stderr } = await run(
      STELLAR,
      ["contract", "invoke", "--id", contract, "--network", "testnet", "--source-account", source, "--send=yes", "--", ...args],
      { maxBuffer: 1 << 22 },
    );
    return { stdout, stderr };
  } catch (e) {
    return { stdout: e.stdout ?? "", stderr: (e.stderr ?? "") + String(e.message ?? "") };
  }
}

/**
 * The one call an agent framework needs: pay through the vault, get Paid / Pending / Denied back.
 * `reference` (64 hex chars, for example an x402 nonce) is recorded in the vault events.
 */
export async function guardedPay({ contract, agentIdentity, agent, to, amountXlm, amountStroops, reference }) {
  const stroops = amountStroops != null ? BigInt(amountStroops) : toStroops(amountXlm);
  if (stroops <= 0n) return { outcome: "Error", detail: "amount must be positive", tx: null };
  if (reference != null && !/^[0-9a-f]{64}$/.test(reference)) return { outcome: "Error", detail: "reference must be 64 hex chars", tx: null };
  const args = ["--agent", agent, "--to", to, "--amount", stroops.toString()];
  const { stdout, stderr } = await invoke(
    contract,
    agentIdentity,
    reference ? ["pay_ref", ...args, "--memo", reference] : ["pay", ...args],
  );
  return parseInvoke(stdout, stderr);
}

export async function latestLedger() {
  return (await server.getLatestLedger()).sequence;
}

/** Decoded vault events since `startLedger` (same row shape as audit/). */
export async function vaultEvents(contract, startLedger) {
  const { rows } = await collectEvents(server.getEvents.bind(server), {
    contractId: contract,
    startLedger,
    decode: (e) => {
      const topics = e.topic.map((t) => scValToNative(t));
      return { name: String(topics[0]), agent: topics[1] ? String(topics[1]) : "", data: plain(scValToNative(e.value)), ledger: e.ledger, tx: e.txHash };
    },
  });
  return rows;
}

/** The code hash a contract runs and, for an AgentGuard vault, the token it holds. */
export async function vaultInfo(contractId) {
  const wasm = await server.getContractWasmByContractId(contractId);
  const wasmHash = createHash("sha256").update(wasm).digest("hex");
  const client = await sorobanContract.Client.from({ contractId, networkPassphrase: Networks.TESTNET, rpcUrl: RPC_URL });
  const token = typeof client.token === "function" ? String((await client.token()).result) : null;
  return { wasmHash, token };
}

/** Events in one transaction, found through the ledger it landed in. */
export async function eventsOfTx(contract, tx) {
  for (let i = 0; i < 15; i++) {
    const t = await server.getTransaction(tx);
    if (t.status === "SUCCESS") return (await vaultEvents(contract, t.ledger)).filter((r) => r.tx === tx);
    if (t.status === "FAILED") return [];
    await new Promise((r) => setTimeout(r, 1000));
  }
  return [];
}

/**
 * Wait until the owner approves, rejects or the vault refuses request `id`.
 * The contract's request(id) view is the source of truth, so this does not depend on how long
 * the RPC keeps events. Events are read only once the status changes, to find the tx and reason.
 */
export async function waitForDecision(contract, id, startLedger, { source, timeoutMs = 10 * 60_000, everyMs = 5000 } = {}) {
  const until = Date.now() + timeoutMs;
  while (true) {
    const req = source ? await view(contract, source, ["request", "--id", String(id)]) : null;
    const status = statusOf(req);
    if (!source || (status && status !== "Pending")) {
      const rows = await vaultEvents(contract, startLedger);
      const hit = rows.find((r) => ["approved", "rejected", "approval_denied"].includes(r.name) && String(r.data?.id) === String(id));
      if (hit?.name === "approved" || status === "Approved") return { outcome: "Paid", tx: hit?.tx };
      if (hit?.name === "rejected" || status === "Rejected") return { outcome: "Rejected", tx: hit?.tx };
      if (hit || status === "Closed") return { outcome: "Denied", reason: hit ? Number(hit.data.reason) : undefined, tx: hit?.tx };
    }
    if (Date.now() >= until) break;
    await new Promise((r) => setTimeout(r, everyMs));
  }
  return { outcome: "Pending", id, detail: "still waiting for the owner" };
}

/** Request status from the request(id) view, whatever shape the CLI prints the enum in. */
export function statusOf(req) {
  const s = req?.status;
  if (!s) return null;
  if (typeof s === "string") return s;
  if (Array.isArray(s)) return String(s[0]);
  return String(s.tag ?? Object.keys(s)[0]);
}

/** Read-only call (simulated, never sent). Returns the parsed JSON value or null. */
export async function view(contract, source, args) {
  try {
    const { stdout } = await run(
      STELLAR,
      ["contract", "invoke", "--id", contract, "--network", "testnet", "--source-account", source, "--send=no", "--", ...args],
      { maxBuffer: 1 << 22 },
    );
    return JSON.parse(stdout.trim().split("\n").pop());
  } catch {
    return null;
  }
}
