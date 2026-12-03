// Repro: one SQL transaction whose writes exceed Optimystic's 7.5 MiB transaction limit, on a solo strand
// (quereus-plugin-sereus, network transactor, file storage). Bare stack: no Bonum code.
//
//   node test/stack/large-transaction.mjs [megabytes ...]      default: 1 4 10   (fractions allowed: 0.25)
//
// For each size it inserts that many MiB of rows (~1 KiB each) inside BEGIN … COMMIT and reports time, peak
// memory, and how the commit ended. Expected by the stack's own docs: a TransactionTooLargeError, raised before
// anything is sent, telling the writer to split the transaction (db-core network/transaction-size.js).
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { Database } from '@quereus/quereus';
import { connectToStrand } from '@serfab/quereus-plugin-sereus';
import { FileRawStorage } from '@optimystic/db-p2p-storage-fs';

const sizes = process.argv.slice(2).map(Number).filter((n) => n > 0);
const ROW_BYTES = 1024;

for (const mib of sizes.length ? sizes : [1, 4, 10]) {
  const dir = mkdtempSync(join(tmpdir(), 'bonum-large-txn-'));
  const storage = new FileRawStorage(dir);
  const db = new Database();
  const strand = await connectToStrand(db, {
    strandId: randomUUID(), storage, transactor: process.env.TRANSACTOR ?? 'network',
    schema: 'table Item (Id text primary key, Body text not null)', schemaVersion: 1,
  });
  const rows = Math.round((mib * 1024 * 1024) / ROW_BYTES);
  const body = 'x'.repeat(ROW_BYTES - 40);
  const t0 = performance.now();
  let outcome;
  try {
    await db.exec('begin');
    for (let i = 0; i < rows; i += 500) {
      const n = Math.min(500, rows - i);
      const params = [];
      for (let k = 0; k < n; k++) params.push(`item-${i + k}`, body);
      await db.exec(`insert into App.Item (Id, Body) values ${Array(n).fill('(?, ?)').join(', ')}`, params);
    }
    const staged = performance.now();
    await db.exec('commit');
    outcome = `committed (stage ${Math.round(staged - t0)} ms = ${((staged - t0) / rows).toFixed(2)} ms/row, commit ${Math.round(performance.now() - staged)} ms)`;
  } catch (e) {
    outcome = `${e?.name ?? 'Error'}: ${String(e?.message ?? e).slice(0, 160)}`;
    try { await db.exec('rollback'); } catch { /* already ended */ }
  }
  const count = await (async () => { try { for await (const r of db.eval('select count(*) n from App.Item')) return r.n; } catch (e) { return `? (${e.message.slice(0, 60)})`; } })();
  console.log(`${String(mib).padStart(3)} MiB, ${String(rows).padStart(6)} rows: ${Math.round(performance.now() - t0)} ms, max RSS so far ${Math.round(process.resourceUsage().maxRSS / 1024)} MiB, rows after: ${count} — ${outcome}`);
  await strand.shutdown();
  await storage.close?.();
  rmSync(dir, { recursive: true, force: true });
}
process.exit(0);
