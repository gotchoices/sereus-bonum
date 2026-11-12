// Drive the GnuCash import flow to reproduce mapping + import issues.
// Usage: node scripts/test-gnucash.mjs <file.gnucash> [baseUrl] [--stale] [--dump=<out.json>]
//   --dump writes the imported books' balance sheets and an income statement (per account path, presented
//   sign, decimal) for comparing with `bonum report` (the CLI parity check, docs/STATUS.md § J4).
import { chromium } from 'playwright';
import { writeFileSync } from 'node:fs';
const dumpArg = process.argv.find((a) => a.startsWith('--dump='))?.slice('--dump='.length);

const file = process.argv[2] || '../../tmp/Kyle.gnucash';
const base = process.argv[3] || 'http://localhost:5090';
const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 1500, height: 950 } });
const logs = [];
page.on('console', (m) => { const t = m.text(); if (/Import|Failed|error|source_id/i.test(t)) logs.push(`[${m.type()}] ${t}`); });
page.on('pageerror', (e) => logs.push(`[pageerror] ${e.message}`));

try {
  await page.goto(`${base}/import`, { waitUntil: 'networkidle', timeout: 30000 });
  await page.fill('#entity-name', 'Kyle Import Test');
  await page.setInputFiles('input[type=file]', file);
  await page.waitForTimeout(300);
  await page.click('button.btn-primary'); // Next → processFile → mapping
  // Review & Merge: the plan's summary counts.
  await page.waitForSelector('.summary-stats', { timeout: 120000 });
  await page.waitForTimeout(300);
  const stats = await page.evaluate(() => Object.fromEntries(
    [...document.querySelectorAll('.summary-stats .stat-item')].map((el) => [
      el.querySelector('.stat-label')?.textContent?.trim(), el.querySelector('.stat-value')?.textContent?.trim(),
    ]),
  ));
  console.log('PLAN ' + JSON.stringify(stats));

  // Merge.
  const importBtn = page.locator('.dialog-footer button.btn-primary');
  const disabled = await importBtn.isDisabled();
  console.log(`IMPORT button disabled=${disabled}`);
  if (!disabled) {
    await importBtn.click();
    // Import of 17k txns can take a while; poll for an error or the navigation to the entity.
    let outcome = '(pending)';
    for (let i = 0; i < 150; i++) {
      await page.waitForTimeout(2000);
      const state = await page.evaluate(() => ({
        err: document.querySelector('.error-message')?.textContent?.trim() || null,
        path: window.location.pathname,
      }));
      if (state.err) { outcome = 'ERROR: ' + state.err; break; }
      if (!state.path.startsWith('/import')) { outcome = 'SUCCESS → navigated to ' + state.path; break; }
    }
    console.log(`IMPORT result: ${outcome}`);
    if (outcome.startsWith('SUCCESS')) {
      const entityId = outcome.split('/entities/')[1]?.split(/[?/]/)[0];
      // The books as written: counts, and balanced transactions (every txn's entries sum to zero).
      const books = await page.evaluate(async (eid) => {
        const api = window.__bonum;
        if (!api) return 'no dev probe (window.__bonum)';
        const q = async (sql, p) => (await api.rawQuery(sql, p))[0];
        return {
          accounts: Number((await q('select count(*) c from account where entity_id = ?', [eid])).c),
          transactions: Number((await q('select count(*) c from txn where entity_id = ?', [eid])).c),
          entries: Number((await q('select count(*) c from entry where entity_id = ?', [eid])).c),
          unbalancedTxns: Number((await q('select count(*) c from (select txn_id from entry where entity_id = ? group by txn_id having sum(coalesce(value, amount)) <> 0)', [eid])).c),
        };
      }, entityId);
      console.log('BOOKS ' + JSON.stringify(books));
      if (dumpArg) {
        const reports = await page.evaluate(async (eid) => {
          const ds = await window.__bonum.getDataService();
          const groups = new Map((await ds.getAccountGroups()).map((g) => [g.id, g.name]));
          const accounts = await ds.getAccounts(eid);
          const byId = new Map(accounts.map((a) => [a.id, a]));
          const pathOf = (id) => { const a = byId.get(id); return a.parentId && byId.has(a.parentId) ? `${pathOf(a.parentId)} : ${a.name}` : `${groups.get(a.accountGroupId) ?? '?'} : ${a.name}`; };
          const units = new Map((await ds.getUnits()).map((u) => [u.code, u.displayDivisor]));
          const credit = new Set(['LIABILITY', 'EQUITY', 'INCOME']);
          const rows = (bs, types) => bs.accountBalances.filter((a) => types.includes(a.accountType)).map((a) => ({
            type: a.accountType, account: pathOf(a.accountId), unit: a.unit,
            balance: ((credit.has(a.accountType) ? -a.balance : a.balance) / (units.get(a.unit) ?? 100) || 0)
              .toFixed(Math.round(Math.log10(units.get(a.unit) ?? 100))),
          }));
          const out = {};
          for (const asOf of ['2020-06-30', '2025-12-31', '2026-12-31']) out[`bs ${asOf}`] = rows(await ds.getBalanceSheet(eid, asOf), ['ASSET', 'LIABILITY', 'EQUITY']);
          out['income 2025'] = rows(await ds.getBalanceSheet(eid, '2025-12-31', '2025-01-01'), ['INCOME', 'EXPENSE']);
          return out;
        }, entityId);
        writeFileSync(dumpArg, JSON.stringify(reports, null, 1));
        console.log(`DUMP ${dumpArg}`);
      }
    }
  }
  await page.screenshot({ path: 'gnucash.png', fullPage: false });
} catch (e) {
  console.log(`FAILED: ${e.message}`);
  await page.screenshot({ path: 'gnucash-fail.png', fullPage: false });
}
await browser.close();
console.log('\n--- console ---\n' + logs.slice(-25).join('\n'));
