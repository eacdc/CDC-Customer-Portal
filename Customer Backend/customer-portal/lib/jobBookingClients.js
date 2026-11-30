import { db1 } from "./db1.js";
import { db2 } from "./db2.js";
import { normalizeDatabaseKey } from "./salesExecutives.js";

const CACHE_TTL_MS = 5 * 60 * 1000;

/**
 * Every ledger the calculator may quote against, not only the ones already booked.
 *
 * The first leg is LedgerMaster itself, so a customer that has never had a job card
 * is still selectable — that is the whole point of quoting. Rows carrying a
 * Designation are staff (see salesExecutives.js, which keys sales executives off
 * exactly that column) and are excluded; LedgerMaster holds no column this codebase
 * knows of that separates customers from suppliers or expense ledgers, so everything
 * else is included.
 *
 * The second leg keeps every ledger that does appear on a job card, so no name that
 * used to be in the dropdown can drop out of it — a booked ledger stays listed even
 * if it carries a Designation. UNION dedupes the overlap.
 */
const SQL_CALCULATOR_CLIENTS = `
SELECT lm.LedgerID, lm.LedgerName
FROM LedgerMaster lm
WHERE LTRIM(RTRIM(ISNULL(lm.LedgerName, ''))) <> ''
  AND LTRIM(RTRIM(ISNULL(lm.Designation, ''))) = ''
UNION -- ORDER BY below must stay unqualified: SQL Server resolves it against the union result, not an alias
SELECT lm.LedgerID, lm.LedgerName
FROM JobBookingJobCard j
INNER JOIN LedgerMaster lm ON j.LedgerID = lm.LedgerID
WHERE LTRIM(RTRIM(ISNULL(lm.LedgerName, ''))) <> ''
ORDER BY LedgerName
`;

/** @type {Map<string, { at: number; clients: { ledgerId: unknown; ledgerName: string }[] }>} */
const cacheByDb = new Map();

async function getPoolForSite(site) {
  return site === "kol" ? db1() : db2();
}

function rowLedgerName(row) {
  const v = row.LedgerName != null ? row.LedgerName : row.ledgerName;
  return String(v == null ? "" : v).trim();
}

function rowLedgerId(row) {
  if (row.LedgerID != null) return row.LedgerID;
  if (row.LedgerId != null) return row.LedgerId;
  return row.ledgerID != null ? row.ledgerID : row.ledgerId;
}

/**
 * Clients for the calculator client dropdowns: every non-staff ledger, plus every
 * ledger that appears on a job card. Deduped by (LedgerID, LedgerName) and sorted by name.
 * @param {'ahm'|'kol'} databaseKey
 * @returns {Promise<{ ledgerId: unknown; ledgerName: string }[]>}
 */
export async function listJobBookingClients(databaseKey) {
  const key = normalizeDatabaseKey(databaseKey);
  if (!key) throw new Error("Invalid database key");

  const now = Date.now();
  const cached = cacheByDb.get(key);
  if (cached && now - cached.at < CACHE_TTL_MS) {
    return cached.clients;
  }

  const pool = await getPoolForSite(key);
  const result = await pool.request().query(SQL_CALCULATOR_CLIENTS);
  const recordset = result.recordset || [];

  // UNION dedupes by (LedgerID, LedgerName), but the dropdown keys options by name
  // alone, so two ledger IDs sharing a name would render twice. Keep the first.
  const seenNames = new Set();
  const clients = [];
  for (const r of recordset) {
    const ledgerName = rowLedgerName(r);
    if (!ledgerName) continue;
    const dedupeKey = ledgerName.toLowerCase();
    if (seenNames.has(dedupeKey)) continue;
    seenNames.add(dedupeKey);
    clients.push({ ledgerId: rowLedgerId(r), ledgerName });
  }

  cacheByDb.set(key, { at: now, clients });
  return clients;
}
