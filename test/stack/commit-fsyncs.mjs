// Repro: on a solo strand, one SQL transaction's commit syncs the disk once per block it touches, one block after
// another, so its time is (blocks touched) × (fsync latency) while the CPU idles. Bare stack: no Bonum code
// (quereus-plugin-sereus, solo node, file storage).
//
//   node test/stack/commit-fsyncs.mjs [rows=1000] [indexes=4] [commits=3]
//
// Each commit inserts `rows` rows into one table with `indexes` secondary indexes, inside BEGIN … COMMIT. It counts
// every fsync the process makes (FileHandle.sync and datasync, patched) and the time spent in them, and reports per
// commit: wall time, CPU, fsyncs, time inside fsync, and blocks written (files under blocks/ that the commit added or
// changed). Also prints this disk's cost of one fsync, measured the same way, for scale. TRANSACTOR=local to compare.
import { Database } from '@quereus/quereus';
import { connectToStrand } from '@serfab/quereus-plugin-sereus';
import { FileRawStorage } from '@optimystic/db-p2p-storage-fs';
import { mkdtempSync, rmSync, readdirSync, statSync } from 'node:fs';
import { open } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';

const [rows = 1000, indexes = 4, commits = 3] = process.argv.slice(2).map(Number);

// Count and time every fsync the process makes.
const probe = await open(join(tmpdir(), `commit-fsyncs-probe-${process.pid}`), 'w');
const FileHandle = Object.getPrototypeOf(probe);
const syncs = { n: 0, ms: 0 };
for (const name of ['sync', 'datasync']) {
  const original = FileHandle[name];
  FileHandle[name] = async function (...args) {
    const t = performance.now();
    try { return await original.apply(this, args); } finally { syncs.n++; syncs.ms += performance.now() - t; }
  };
}
await probe.write('x'.repeat(4096));
let t = performance.now();
for (let i = 0; i < 20; i++) await probe.sync();
const fsyncMs = (performance.now() - t) / 20;
await probe.close();
rmSync(join(tmpdir(), `commit-fsyncs-probe-${process.pid}`));
syncs.n = 0; syncs.ms = 0;

// FSOPS=1: count and time every fs.promises call made during each commit, by function.
import * as fsp from 'node:fs/promises';
import { createRequire } from 'node:module';
const fsOps = new Map();
if (process.env.FSOPS) {
  const mod = createRequire(import.meta.url)('node:fs').promises;
  for (const name of Object.keys(mod)) {
    const original = mod[name];
    if (typeof original !== 'function' || name === 'constants') continue;
    mod[name] = async function (...args) {
      const t = performance.now();
      try { return await original.apply(this, args); } finally { const e = fsOps.get(name) ?? { n: 0, ms: 0 }; e.n++; e.ms += performance.now() - t; fsOps.set(name, e); }
    };
  }
}

// TIMERS=1: tally the delays of timers armed during each commit, by caller.
if (process.env.TIMERS) {
  const original = globalThis.setTimeout;
  globalThis.setTimeout = function (fn, ms, ...rest) {
    if (globalThis.__timers && ms > 0) {
      const where = (new Error().stack ?? '').split('\n').slice(2, 5).map((l) => l.trim().replace(/^at /, '').replace(/\(.*node_modules\//, '(')).join(' < ');
      const e = globalThis.__timers.get(`${ms} ms @ ${where}`) ?? { n: 0, ms: 0 };
      e.n++; e.ms += ms; globalThis.__timers.set(`${ms} ms @ ${where}`, e);
    }
    return original.call(this, fn, ms, ...rest);
  };
}

const cols = Array.from({ length: indexes }, (_, i) => `C${i}`);
const schema = `table Item (Id text primary key, ${cols.map((c) => `${c} text not null`).join(', ')}, Body text not null); `
  + cols.map((c) => `index Item_${c} on Item (${c})`).join('; ');
const dir = mkdtempSync(join(tmpdir(), 'bonum-commit-fsyncs-'));
const storage = new FileRawStorage(dir, process.env.IDLE_FLUSH_MS ? { idleFlushMs: Number(process.env.IDLE_FLUSH_MS) } : {});
const db = new Database();
const strand = await connectToStrand(db, { strandId: randomUUID(), storage, transactor: process.env.TRANSACTOR ?? 'network', schema, schemaVersion: 1 });

const blockFiles = () => {
  const seen = new Map();
  const walk = (d) => { for (const e of readdirSync(d, { withFileTypes: true })) { const p = join(d, e.name); if (e.isDirectory()) walk(p); else if (/\/blocks\//.test(p)) seen.set(p, statSync(p).mtimeMs); } };
  walk(dir);
  return seen;
};

console.log(`${process.env.TRANSACTOR ?? 'network'} transactor; one fsync on this disk: ${fsyncMs.toFixed(1)} ms`);
for (let c = 0; c < commits; c++) {
  await db.exec('begin');
  for (let i = 0; i < rows; i += 200) {
    const n = Math.min(200, rows - i), params = [];
    for (let k = 0; k < n; k++) params.push(`c${c}-r${i + k}`, ...cols.map((_, j) => `v${(c * rows + i + k) * (j + 7) % 997}`), 'x'.repeat(100));
    await db.exec(`insert into App.Item (Id, ${cols.join(', ')}, Body) values ${Array(n).fill(`(${Array(indexes + 2).fill('?').join(', ')})`).join(', ')}`, params);
  }
  const before = blockFiles();
  syncs.n = 0; syncs.ms = 0;
  const t0 = performance.now(), cpu0 = process.cpuUsage();
  if (process.env.TIMERS) globalThis.__timers = new Map();
  fsOps.clear();
  await db.exec('commit');
  if (process.env.TIMERS) { for (const [k, v] of [...globalThis.__timers].sort((a, b) => b[1].ms - a[1].ms).slice(0, 8)) console.log(`  timers ${v.n}× total ${Math.round(v.ms)} ms: ${k}`); globalThis.__timers = undefined; }
  const wall = performance.now() - t0, cpu = process.cpuUsage(cpu0);
  if (process.env.FSOPS) console.log('  fs: ' + [...fsOps].sort((a, b) => b[1].ms - a[1].ms).map(([k, v]) => `${k} ${v.n}× ${Math.round(v.ms)} ms`).join(', '));
  const after = blockFiles();
  const touched = [...after].filter(([p, m]) => before.get(p) !== m).length;
  console.log(`commit ${c + 1} (${rows} rows): ${Math.round(wall)} ms wall, ${Math.round((cpu.user + cpu.system) / 1000)} ms CPU; `
    + `${syncs.n} fsyncs taking ${Math.round(syncs.ms)} ms; ${touched} block files written`);
}
await strand.shutdown();
await storage.close?.();
rmSync(dir, { recursive: true, force: true });
process.exit(0);
