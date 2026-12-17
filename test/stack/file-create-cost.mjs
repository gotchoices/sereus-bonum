// Probe: what this disk charges for creating small files, the unit of FileWriteLog's tree writes (one mkdir + one
// writeFile per entry, awaited in turn). No Sereus code: plain node:fs, for scale beside the stack repros.
//
//   node test/stack/file-create-cost.mjs [files=300] [dir=os tmpdir]
//
// Prints the cost per file of mkdir (recursive) + writeFile of 8 KB, issued one at a time and all at once.
import { writeFile, mkdir, mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

const [n = 300] = process.argv.slice(2, 3).map(Number);
const dir = await mkdtemp(join(process.argv[3] ?? tmpdir(), 'file-create-cost-'));
const buf = Buffer.alloc(8000, 1);

let t = performance.now();
for (let i = 0; i < n; i++) {
  const d = join(dir, 'seq', String(i % 30));
  await mkdir(d, { recursive: true });
  await writeFile(join(d, `f${i}.json`), buf);
}
const sequential = (performance.now() - t) / n;

t = performance.now();
await Promise.all(Array.from({ length: n }, async (_, i) => {
  const d = join(dir, 'par', String(i % 30));
  await mkdir(d, { recursive: true });
  await writeFile(join(d, `f${i}.json`), buf);
}));
const concurrent = (performance.now() - t) / n;

console.log(`mkdir + writeFile of 8 KB, ${n} files: one at a time ${sequential.toFixed(2)} ms each; all at once ${concurrent.toFixed(2)} ms each`);
await rm(dir, { recursive: true, force: true });
