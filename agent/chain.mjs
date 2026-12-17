// Talk to the vault on testnet. Signing goes through the stellar CLI, so keys stay
// in the OS keychain (`stellar keys generate --secure-store`) and never touch this process.

import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { rpc, scValToNative } from "@stellar/stellar-sdk";
import { parseInvoke, toStroops } from "./lib.mjs";

const run = promisify(execFile);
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

/** The one call an agent framework needs: pay through the vault, get Paid / Pending / Denied back. */
export async function guardedPay({ contract, agentIdentity, agent, to, amountXlm, amountStroops }) {
  const stroops = amountStroops != null ? BigInt(amountStroops) : toStroops(amountXlm);
  if (stroops <= 0n) return { outcome: "Error", detail: "amount must be positive", tx: null };
  const { stdout, stderr } = await invoke(contract, agentIdentity, [
    "pay", "--agent", agent, "--to", to, "--amount", stroops.toString(),
  ]);
  return parseInvoke(stdout, stderr);
}

export async function latestLedger() {
  return (await server.getLatestLedger()).sequence;
}

/** Decoded vault events since `startLedger` (same row shape as audit/). */
export async function vaultEvents(contract, startLedger) {
  const rows = [];
  let cursor;
  for (let page = 0; page < 20; page++) {
    const req = { filters: [{ type: "contract", contractIds: [contract] }], limit: 200 };
    if (cursor) req.cursor = cursor;
    else req.startLedger = startLedger;
    const res = await server.getEvents(req);
    for (const e of res.events) {
      const topics = e.topic.map((t) => scValToNative(t));
      const data = scValToNative(e.value);
      for (const k of Object.keys(data ?? {})) if (typeof data[k] === "bigint") data[k] = data[k].toString();
      rows.push({ name: String(topics[0]), agent: topics[1] ? String(topics[1]) : "", data, ledger: e.ledger, tx: e.txHash });
    }
    if (res.events.length < 200) break;
    cursor = res.cursor;
  }
  return rows;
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
