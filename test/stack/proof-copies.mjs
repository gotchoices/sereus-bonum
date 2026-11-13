// Repro: every block a commit touches stores its own full copy of the commit's proof. Bare stack: solo strand
// (quereus-plugin-sereus, network transactor, FileRawStorage); one table with a few secondary indexes.
//
//   node test/stack/proof-copies.mjs [commits=5] [rowsPerCommit=500] [indexes=4]
//
// After the load it groups the strand directory's proofs/*.json by content and prints, per distinct proof, how many
// copies are on disk and their total, next to the size of the block data itself.
import { mkdtempSync, rmSync, readdirSync, statSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID, createHash } from 'node:crypto';
import { Database } from '@quereus/quereus';
import { connectToStrand } from '@serfab/quereus-plugin-sereus';
import { FileRawStorage } from '@optimystic/db-p2p-storage-fs';

const [commits = 5, perCommit = 500, indexes = 4] = process.argv.slice(2).map(Number);
const cols = Array.from({ length: indexes }, (_, i) => `C${i}`);
const schema = `table Item (Id text primary key, ${cols.map((c) => `${c} text not null`).join(', ')}, Body text not null); `
  + cols.map((c) => `index Item_${c} on Item (${c})`).join('; ');
const dir = mkdtempSync(join(tmpdir(), 'bonum-proof-copies-'));
const storage = new FileRawStorage(dir);
const db = new Database();
const strand = await connectToStrand(db, { strandId: randomUUID(), storage, transactor: process.env.TRANSACTOR ?? 'network', schema });
for (let c = 0; c < commits; c++) {
  await db.exec('begin');
  for (let i = 0; i < perCommit; i += 200) {
    const n = Math.min(200, perCommit - i), params = [];
    for (let k = 0; k < n; k++) params.push(`c${c}-r${i + k}`, ...cols.map((_, j) => `v${(c * perCommit + i + k) * (j + 7) % 997}`), 'x'.repeat(100));
    await db.exec(`insert into App.Item (Id, ${cols.join(', ')}, Body) values ${Array(n).fill(`(${Array(indexes + 2).fill('?').join(', ')})`).join(', ')}`, params);
  }
  await db.exec('commit');
}
await strand.shutdown();
await storage.close?.();

const files = [];
const walk = (d) => { for (const e of readdirSync(d, { withFileTypes: true })) { const p = join(d, e.name); e.isDirectory() ? walk(p) : files.push(p); } };
walk(dir);
const bytesOf = (re) => files.filter((f) => re.test(f)).reduce((s, f) => s + statSync(f).size, 0);
const proofs = new Map();
for (const f of files.filter((f) => /\/proofs\//.test(f))) {
  const h = createHash('md5').update(readFileSync(f)).digest('hex');
  const e = proofs.get(h) ?? { copies: 0, size: statSync(f).size };
  e.copies++; proofs.set(h, e);
}
const MB = (b) => (b / 1048576).toFixed(1) + ' MB';
console.log(`${commits} commits × ${perCommit} rows, ${indexes} indexes: block data ${MB(bytesOf(/\/blocks\//))}, proofs ${MB(bytesOf(/\/proofs\//))} `
  + `(${proofs.size} distinct, ${[...proofs.values()].reduce((s, e) => s + e.copies, 0)} files)`);
for (const e of [...proofs.values()].sort((a, b) => b.copies * b.size - a.copies * a.size).slice(0, 5)) {
  console.log(`  one proof of ${(e.size / 1024).toFixed(0)} KB stored ${e.copies} times = ${MB(e.copies * e.size)}`);
}
rmSync(dir, { recursive: true, force: true });
process.exit(0);
