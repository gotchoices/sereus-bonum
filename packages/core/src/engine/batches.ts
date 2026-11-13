// Splitting a bulk write into commits a strand can take. Optimystic caps a transaction at 7.5 MiB encoded
// (MAX_TRANSACTION_BYTES), and the encoding runs ~2.2× the rows' JSON (docs/sereus-findings.md S7), so a whole
// book can't go in one commit. Each batch holds whole transactions, every one with all its entries and with the
// delete of the version it replaces, so every commit leaves the books balanced.
import type { BulkImportData, Entry, Transaction } from '../model/index.js';

/** Default budget per strand commit, measured as the rows' JSON: ~2.3 MB once encoded, a third of the cap. */
export const STRAND_COMMIT_BYTES = 1024 * 1024;

const size = (v: unknown) => JSON.stringify(v).length;
const empty = (): BulkImportData => ({ accounts: [], transactions: [], entries: [] });

/**
 * `data` as one or more batches under `maxBytes` each (an item larger than the budget goes alone). Order: accounts
 * (with units and account updates) first, since transactions reference them; then transactions; then pure
 * deletions; then rates. With no budget (`Infinity`) it is the one batch it was.
 */
export function splitForCommits(data: BulkImportData, maxBytes: number): BulkImportData[] {
  if (!Number.isFinite(maxBytes)) return [data];
  const batches: BulkImportData[] = [];
  let cur = empty(), curBytes = 0;
  const flush = () => { if (curBytes > 0) { batches.push(cur); cur = empty(); curBytes = 0; } };
  const add = (bytes: number, put: (b: BulkImportData) => void) => {
    if (curBytes > 0 && curBytes + bytes > maxBytes) flush();
    put(cur);
    curBytes += bytes || 1;
  };

  // Units and account updates are small; they ride with the first accounts. Accounts arrive parents-first.
  if (data.units?.length) add(size(data.units), (b) => { b.units = [...data.units!]; });
  if (data.updateAccounts?.length) add(size(data.updateAccounts), (b) => { b.updateAccounts = [...data.updateAccounts!]; });
  for (const a of data.accounts) add(size(a), (b) => b.accounts.push(a));
  flush();

  const entriesOf = new Map<string, Entry[]>();
  for (const e of data.entries) (entriesOf.get(e.transactionId) ?? entriesOf.set(e.transactionId, []).get(e.transactionId)!).push(e);
  const deletes = new Set(data.deleteTransactionIds ?? []);
  const written = new Set<string>();
  for (const t of data.transactions) {
    const entries = entriesOf.get(t.id) ?? [];
    const replaces = deletes.has(t.id);
    written.add(t.id);
    add(size(t) + size(entries), (b) => {
      b.transactions.push(t as Transaction);
      b.entries.push(...entries);
      if (replaces) (b.deleteTransactionIds ??= []).push(t.id);
    });
  }
  flush();

  // Pure deletions (transactions gone from the source): ids only, so many fit a batch.
  for (const id of deletes) if (!written.has(id)) add(id.length + 200, (b) => { (b.deleteTransactionIds ??= []).push(id); });
  flush();

  for (const r of data.rates ?? []) add(size(r), (b) => { (b.rates ??= []).push(r); });
  flush();
  return batches.length ? batches : [data];
}
