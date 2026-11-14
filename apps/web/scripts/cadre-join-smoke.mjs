// J6 smoke: a browser joins the cadre the `bonum` CLI founded, through Settings → Sereus, and the two replicate.
//   CLI (profile in a temp home): init --strand, listen, found, sync a sample book, invite-device, serve.
//   Browser (vite dev, VITE_BACKEND=quereus-p2p): lands on /sereus (not set up), pastes the invitation, joins,
//   must see the CLI's entity; then writes an entity of its own, which the CLI's copy must hold after it stops.
// Usage (from apps/web, after `yarn cli --version` has built the CLI): node scripts/cadre-join-smoke.mjs
// Every stage has a timeout and logs, so a hang shows where it hung.
import { chromium } from 'playwright';
import { spawn, spawnSync } from 'node:child_process';
import { mkdtempSync, writeFileSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer } from 'node:net';

const T0 = Date.now();
const say = (...a) => console.log(`[+${((Date.now() - T0) / 1000).toFixed(1)}s]`, ...a);
const withT = (p, ms, what) => Promise.race([p, new Promise((_, r) => setTimeout(() => r(new Error(`TIMEOUT ${what} after ${ms}ms`)), ms))]);
const freePort = () => new Promise((res) => { const s = createServer().listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => res(port)); }); });

const repo = new URL('../../../', import.meta.url).pathname;
const BIN = join(repo, 'apps/cli/dist/bonum.js');
const home = mkdtempSync(join(tmpdir(), 'bonum-join-smoke-'));
const env = { ...process.env, BONUM_HOME: home };
const bonum = (...args) => {
  const r = spawnSync(process.execPath, [BIN, '-p', 'cli', '--wait', '120', ...args], { env, encoding: 'utf8' });
  if (r.status !== 0) throw new Error(`bonum ${args.join(' ')} → ${r.status}: ${r.stderr.trim().split('\n').pop()}`);
  return r.stdout;
};
const sample = readFileSync(join(repo, 'packages/core/src/testing/gnucash-sample.ts'), 'utf8');
writeFileSync(join(home, 'sample.gnucash'), sample.slice(sample.indexOf('`') + 1, sample.lastIndexOf('</gnc-v2>') + 9));

let serve, vite, browser, failed = false;
try {
  bonum('init', '--strand');
  bonum('listen', `/ip4/127.0.0.1/tcp/${await freePort()}/ws`);
  bonum('found', 'Shared books');
  writeFileSync(join(home, 'cli', 'books.yaml'), `books:\n  - file: ${join(home, 'sample.gnucash')}\n    entity: From CLI\n`);
  bonum('sync');
  const invitation = bonum('invite-device').split('\n').find((l) => l.startsWith('invitation\t')).split('\t')[1];
  say('CLI: books founded, synced, invitation minted');

  serve = spawn(process.execPath, [BIN, '-p', 'cli', 'serve'], { env });
  await withT(new Promise((res, rej) => {
    serve.stderr.on('data', (d) => { if (/serving:/.test(String(d))) res(); });
    serve.on('exit', (c) => rej(new Error(`serve exited ${c}`)));
  }), 120_000, 'serve');
  say('CLI: serving');

  const port = await freePort();
  vite = spawn(join(repo, 'apps/web/node_modules/.bin/vite'), ['dev', '--port', String(port), '--strictPort'],
    { cwd: join(repo, 'apps/web'), env: { ...process.env, VITE_BACKEND: 'quereus-p2p' }, detached: true, stdio: ['ignore', 'pipe', 'pipe'] });
  await withT(new Promise((res) => { let b = ''; const on = (d) => { b += d; if (/Local:\s+http/.test(b)) res(); }; vite.stdout.on('data', on); vite.stderr.on('data', on); }), 90_000, 'vite');
  say('vite up (Sereus mode)');

  browser = await chromium.launch();
  const page = await (await browser.newContext()).newPage();
  page.on('console', (m) => { const t = m.text(); if (/\[Cadre\]|rror/i.test(t) && !/blocked/.test(t)) say('  page:', m.type(), t.slice(0, 200)); });
  page.on('pageerror', (e) => say('  PAGEERROR', String(e).slice(0, 300)));
  await page.goto(`http://localhost:${port}/`, { waitUntil: 'networkidle', timeout: 60_000 });
  await withT(page.waitForURL('**/sereus', { timeout: 60_000 }), 65_000, 'redirect to /sereus');
  say('browser: not set up → /sereus');

  await page.fill('[data-testid=invitation]', invitation);
  await page.click('button:has-text("Join")');
  await withT(page.waitForURL((u) => u.pathname === '/', { timeout: 240_000 }), 245_000, 'join');
  say('browser: joined, back on Home');

  const names = async () => page.evaluate(async () => (await (await window.__bonum.getDataService()).getEntities()).map((e) => e.name).sort());
  const seen = await withT(names(), 60_000, 'browser entities');
  say('browser sees entities:', JSON.stringify(seen));
  if (!seen.includes('From CLI')) throw new Error('the browser did not receive the CLI\'s books');

  await withT(page.evaluate(async () => (await window.__bonum.getDataService()).createEntity({ name: 'From browser', baseUnit: 'USD' })), 120_000, 'browser write');
  say('browser: wrote an entity');
  await new Promise((r) => setTimeout(r, 5000)); // let the commit reach the CLI's node

  const stopped = new Promise((r) => serve.once('exit', r));
  serve.kill('SIGINT');
  await withT(stopped, 60_000, 'serve stop');
  serve = undefined;
  const cliNames = bonum('--json', 'entities').trim().split('\n').map((l) => JSON.parse(l).name).sort();
  say('CLI copy holds:', JSON.stringify(cliNames));
  if (!cliNames.includes('From browser')) throw new Error('the CLI did not receive the browser\'s write');
  say('PASS');
} catch (e) {
  failed = true;
  say('FAILED:', String(e?.message ?? e).slice(0, 400));
} finally {
  await browser?.close().catch(() => {});
  serve?.kill('SIGINT');
  try { process.kill(-vite.pid, 'SIGTERM'); } catch { /* not started */ }
  await new Promise((r) => setTimeout(r, 1000));
  rmSync(home, { recursive: true, force: true, maxRetries: 5, retryDelay: 500 });
  process.exit(failed ? 1 : 0);
}
