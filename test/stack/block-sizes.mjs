// After one committed transaction of N MiB of rows, list the largest stored blocks. BLOCK_TARGET_BYTES (1 MiB)
// says a block holding many entries rolls over at 1 MiB; this shows whether a single transaction's blocks do.
//   node block-sizes.mjs [mib=3.5] [commits=1]
import { mkdtempSync, rmSync, readdirSync, statSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { Database } from '@quereus/quereus';
import { connectToStrand } from '@serfab/quereus-plugin-sereus';
import { FileRawStorage } from '@optimystic/db-p2p-storage-fs';

const mib = Number(process.argv[2] ?? 3.5), commits = Number(process.argv[3] ?? 1);
const dir = mkdtempSync(join(tmpdir(), 'block-sizes-'));
const storage = new FileRawStorage(dir);
const db = new Database();
const strand = await connectToStrand(db, { strandId: randomUUID(), storage, transactor: process.env.TRANSACTOR ?? 'network',
  schema: 'table Item (Id text primary key, Body text not null)', schemaVersion: 1 });
const perCommit = Math.round((mib * 1024 * 1024) / 1024 / commits), body = 'x'.repeat(984);
for (let c = 0; c < commits; c++) {
  await db.exec('begin');
  for (let i = 0; i < perCommit; i += 500) {
    const n = Math.min(500, perCommit - i), p = [];
    for (let k = 0; k < n; k++) p.push(`c${c}-item-${i + k}`, body);
    await db.exec(`insert into App.Item (Id, Body) values ${Array(n).fill('(?, ?)').join(', ')}`, p);
  }
  await db.exec('commit');
}
await strand.shutdown(); await storage.close?.();
const files = [];
const walk = (d) => { for (const e of readdirSync(d, { withFileTypes: true })) { const p = join(d, e.name); e.isDirectory() ? walk(p) : files.push(p); } };
walk(dir);
const blocks = files.filter((f) => /\/blocks\//.test(f)).map((f) => ({ f, size: statSync(f).size })).sort((a, b) => b.size - a.size);
console.log(`${mib} MiB of rows in ${commits} commit(s): ${blocks.length} block files; largest:`);
for (const b of blocks.slice(0, 4)) {
  let kind = '';
  try { const j = JSON.parse(readFileSync(b.f, 'utf8')); kind = Object.keys(j).slice(0, 6).join(',') + (j.header?.type ? ` type=${j.header.type}` : ''); } catch { /* not json */ }
  console.log(`  ${(b.size / 1048576).toFixed(2)} MiB  ${kind}`);
}
rmSync(dir, { recursive: true, force: true });
process.exit(0);
