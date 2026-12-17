// Read every event of one contract from Stellar RPC, following the cursor to the chain tip.
// Shared by the browser console, the audit CLI and the agent tools. No dependencies.
//
// Stellar RPC getEvents scans a bounded ledger window per call. A page can come back short or
// even empty while later ledgers still hold events, so "fewer than `limit` events" does not mean
// "done". The cursor encodes the last ledger scanned; we stop only when it reaches latestLedger.

/** Ledger sequence encoded in a getEvents cursor ("<toid>-<index>", ledger in the top 32 bits). */
export function cursorLedger(cursor) {
  try {
    return Number(BigInt(String(cursor).split("-")[0]) >> 32n);
  } catch {
    return NaN;
  }
}

/**
 * @param getEvents  (req) => Promise<{ events, cursor, latestLedger }>, e.g. server.getEvents.bind(server)
 * @param opts.contractId  contract to read
 * @param opts.startLedger first ledger to scan
 * @param opts.decode      maps one raw event to a row
 * @param opts.maxPages    safety stop (each page scans one RPC window)
 * @returns { rows, complete } where complete is false only if maxPages ran out first
 */
export async function collectEvents(getEvents, { contractId, startLedger, decode = (e) => e, maxPages = 400, limit = 200 }) {
  const filters = [{ type: "contract", contractIds: [contractId] }];
  const rows = [];
  let cursor;
  for (let page = 0; page < maxPages; page++) {
    const req = cursor ? { filters, limit, cursor } : { filters, limit, startLedger };
    const res = await getEvents(req);
    for (const e of res.events ?? []) rows.push(decode(e));
    if (!res.cursor) return { rows, complete: true };
    const reached = cursorLedger(res.cursor);
    const full = (res.events ?? []).length >= limit;
    if (!full && (Number.isNaN(reached) || reached >= res.latestLedger)) return { rows, complete: true };
    if (res.cursor === cursor && !full) return { rows, complete: true }; // RPC made no progress
    cursor = res.cursor;
  }
  return { rows, complete: false };
}
