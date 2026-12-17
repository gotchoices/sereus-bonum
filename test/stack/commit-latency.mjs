// Repro: commit latency on a solo strand (quereus-plugin-sereus, network transactor, file storage), many small
// sequential transactions in one session. Bare stack: no Bonum code.
//
//   node test/stack/commit-latency.mjs [transactions=40] [rowsPerTransaction=50]
//
// Prints each commit's time and a summary. Looks for commits that stall for seconds when their neighbours of the
// same size take milliseconds (seen in large-transaction.mjs: 2 MiB commits of 0.9 s and of 8–25 s).
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { Database } from '@quereus/quereus';
import { connectToStrand } from '@serfab/quereus-plugin-sereus';
import { fileNodeStorage } from '@optimystic/db-p2p-storage-fs';
import { memoryNodeStorage } from '@optimystic/db-p2p';

const txns = Number(process.argv[2] ?? 40), perTxn = Number(process.argv[3] ?? 50);
const dir = mkdtempSync(join(tmpdir(), 'bonum-commit-latency-'));
const storage = process.env.STORAGE === 'memory' ? memoryNodeStorage() : fileNodeStorage(dir, {
  ...(process.env.CHECKPOINT_MIB ? { checkpointBytes: Number(process.env.CHECKPOINT_MIB) * 1048576 } : {}),
  ...(process.env.IDLE_FLUSH_MS ? { idleFlushMs: Number(process.env.IDLE_FLUSH_MS) } : {}),
});
const db = new Database();
const strand = await connectToStrand(db, {
  strandId: randomUUID(), storage, transactor: process.env.TRANSACTOR ?? 'network',
  schema: 'table Item (Id text primary key, Body text not null)', schemaVersion: 1,
});
const body = 'x'.repeat(200);
const times = [];
const t00 = performance.now();
for (let t = 0; t < txns; t++) {
  await db.exec('begin');
  const params = [];
  for (let k = 0; k < perTxn; k++) params.push(`t${t}-r${k}`, body);
  await db.exec(`insert into App.Item (Id, Body) values ${Array(perTxn).fill('(?, ?)').join(', ')}`, params);
  const c0 = performance.now();
  const cpu0 = process.cpuUsage();
  await db.exec('commit');
  const ms = performance.now() - c0;
  const cpu = process.cpuUsage(cpu0);
  const cpuMs = (cpu.user + cpu.system) / 1000;
  times.push(ms);
  // CPU time well under wall time means the commit was waiting (a timer, I/O, a peer), not computing.
  console.log(`commit ${String(t + 1).padStart(3)}: ${ms.toFixed(0).padStart(6)} ms wall, ${cpuMs.toFixed(0).padStart(6)} ms CPU  (at +${((performance.now() - t00) / 1000).toFixed(1)} s)`);
}
const sorted = [...times].sort((a, b) => a - b);
const q = (p) => sorted[Math.min(sorted.length - 1, Math.floor(p * sorted.length))].toFixed(0);
console.log(`${txns} commits of ${perTxn} rows: median ${q(0.5)} ms, p90 ${q(0.9)} ms, max ${q(1)} ms; `
  + `${times.filter((x) => x > 2000).length} over 2 s; total ${((performance.now() - t00) / 1000).toFixed(1)} s`);
await strand.shutdown();
await storage.close?.();
rmSync(dir, { recursive: true, force: true });
process.exit(0);
