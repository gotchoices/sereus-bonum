// Part-C workaround tripwires (docs/quereus-workarounds.md). Measures, IN THE SAME RUN, the "workaround"
// path and the "naive" path we'd prefer, and asserts the workaround still wins. A same-run ratio cancels
// machine drift. When Quereus improves enough that the naive path wins, the tripwire FAILS — and that
// failure is the signal to go delete the workaround (read the message, don't just re-green it).
//
// One test seeds one fixture (quereus-local bulk import is the slow part), then runs every comparison
// against it — so add tripwires here as extra measurements, not extra seeds.
import { test, expect } from '@playwright/test';
import { waitForProbe, seedBooks, fixtureExists } from '../support/harness';

const FIXTURE = 'books-wide.json'; // wide chart (≈100 accts × ~135 months) so the MV is large enough for W4;
                                   // reproducible via `node apps/web/scripts/gen-books.mjs wide`

type Probe = {
  rawQuery: (sql: string, params?: unknown[]) => Promise<Record<string, unknown>[]>;
  run: (sql: string, params?: unknown[]) => Promise<void>;
  getDataService: () => Promise<{ getLedgerEntries: (id: string, o?: { sortOrder?: 'oldest' | 'newest' }) => Promise<unknown[]> }>;
};
type Win = { __bonum: Probe };

test.describe('quereus-local workaround tripwires', () => {
  test.skip(!fixtureExists(FIXTURE), `${FIXTURE} missing — run: node apps/web/scripts/gen-books.mjs`);

  test('workarounds and revert guards (W1 join, W4 MV read, W5 horizon)', async ({ page }) => {
    await waitForProbe(page);
    const eid = await seedBooks(page, FIXTURE);

    const r = await page.evaluate(async (entityId) => {
      const api = (window as unknown as Win).__bonum;
      const now = () => performance.now();
      const med = async (fn: () => Promise<unknown>, n = 2) => {
        await fn(); const ts: number[] = [];
        for (let i = 0; i < n; i++) { const s = now(); await fn(); ts.push(now() - s); }
        return ts.sort((a, b) => a - b)[Math.floor(n / 2)];
      };

      // W1 — full-scan entry + JS group  vs  entry⋈txn SQL grouped join.
      const w1_js = await med(async () => {
        const bal = new Map<string, number>();
        for (const e of await api.rawQuery(`select account_id, amount, entity_id from entry`)) {
          if (e.entity_id === entityId) bal.set(e.account_id as string, (bal.get(e.account_id as string) ?? 0) + Number(e.amount));
        }
        return bal;
      });
      const w1_sql = await med(() => api.rawQuery(
        `select e.account_id, sum(e.amount) b from entry e join txn t on t.id = e.txn_id where t.entity_id = ? group by e.account_id`,
        [entityId],
      ));

      // W4 (REVERTED on 5.4) — revert guard: production's natural `entity_id = ? AND period < ?` (primary-key
      // prefix seek, no extra index) vs the retired full-scan + JS filter. Single-entity fixture, so both read
      // the same rows; the guard catches the natural form falling back to something much worse.
      const period = '2026-01'; // > the fixture's span → `period < ?` covers ~all months (the as-of-recent case)
      const w4_scan = await med(async () => {
        const bal = new Map<string, number>();
        for (const row of await api.rawQuery(`select account_id, period, balance, cost, entity_id from account_balance_monthly`)) {
          if (row.entity_id === entityId && (row.period as string) < period) bal.set(row.account_id as string, 0);
        }
        return bal;
      });
      const w4_seek = await med(() => api.rawQuery(
        `select account_id, balance, cost from account_balance_monthly where entity_id = ? and period < ?`,
        [entityId, period],
      ));

      // W3 — date range. naive: WHERE entity_id=? AND date<=? (seeks entity_id, then filters the range — the
      // no-range-seek gap)  vs  workaround: full-scan + JS date filter.
      const asOf = '2011-06-15'; // mid-range for the books-wide (2005→2016) span
      const w3_naive = await med(() => api.rawQuery(
        `select account_id, amount from entry where entity_id = ? and date <= ?`, [entityId, asOf]));
      const w3_scan = await med(async () => {
        const out: unknown[] = [];
        for (const e of await api.rawQuery(`select account_id, amount, entity_id, date from entry`)) {
          if (e.entity_id === entityId && (e.date as string) <= asOf) out.push(e);
        }
        return out;
      });

      // W5 revert guard (max_entry_date retired, Quereus 5.1): getBalanceSheet reads its horizon live as
      // max(date) over txn (NOT NULL, idx_txn_entity_date) — a one-row index-boundary read, walked backwards.
      // Same-run contrast: a full read of txn's dates. If max() drifts back toward the scan, the boundary
      // read regressed (e.g. txn.date became nullable, or the index lost its leading entity_id).
      const w5_max = await med(() => api.rawQuery(`select max(date) m from txn where entity_id = ?`, [entityId]));
      const w5_scan = await med(() => api.rawQuery(`select date, entity_id from txn`));

      const mvRows = Number((await api.rawQuery(
        `select count(*) c from account_balance_monthly where entity_id = ?`, [entityId]))[0].c);

      // Ledger revert guard (W1 partial): getLedgerEntries is now O(account) via targeted seeks, falling back
      // to a full scan (O(table)) only past the store's multi-seek window. A typical account must be much
      // faster than the busiest (fallback) one; if they converge, the targeted path regressed to a full scan.
      const ds = await api.getDataService();
      const counts = (await api.rawQuery(
        `select account_id, count(*) c from entry where entity_id = ? group by account_id order by c`, [entityId]))
        .filter((a) => Number(a.c) > 0);
      const small = counts[Math.floor(counts.length * 0.25)] as { account_id: string; c: number };
      const huge = counts[counts.length - 1] as { account_id: string; c: number };
      const led_small = await med(() => ds.getLedgerEntries(small.account_id, { sortOrder: 'newest' }));
      const led_huge = await med(() => ds.getLedgerEntries(huge.account_id, { sortOrder: 'newest' }));

      return {
        led_smallEntries: Number(small.c), led_small: Math.round(led_small),
        led_hugeEntries: Number(huge.c), led_huge: Math.round(led_huge),
        mvRows,
        w1_js: Math.round(w1_js), w1_sql: Math.round(w1_sql),
        w4_scan: Math.round(w4_scan), w4_seek: Math.round(w4_seek),
        w3_scan: Math.round(w3_scan), w3_naive: Math.round(w3_naive),
        w5_max: Math.round(w5_max), w5_scan: Math.round(w5_scan),
      };
    }, eid);

    console.log(`  [W1] full-scan+JS ${r.w1_js}ms  vs  SQL join ${r.w1_sql}ms`);
    console.log(`  [W3] full-scan+JS ${r.w3_scan}ms  vs  WHERE date<=? ${r.w3_naive}ms`);
    console.log(`  [W4] natural PK-prefix read ${r.w4_seek}ms  vs  retired full-scan ${r.w4_scan}ms  (MV ${r.mvRows} rows, revert guard)`);
    console.log(`  [W5] live max(txn.date) ${r.w5_max}ms  vs  full read of txn ${r.w5_scan}ms (revert guard)`);

    // W1 — robust at any scale: the join-key push-down gap makes the SQL join scale with total entries.
    expect(
      r.w1_js,
      `W1 tripwire: SQL JOIN (${r.w1_sql}ms) ≤ full-scan+JS (${r.w1_js}ms) — join keys may be pushed to the ` +
      `store now; re-test and consider moving joins back into SQL (quereus-workarounds.md W1).`,
    ).toBeLessThan(r.w1_sql);

    // W4 — revert guard (scale-gated: below ~4k MV rows both are a few ms and the ratio is noise).
    const W4_MIN_MV_ROWS = 4000;
    if (r.mvRows >= W4_MIN_MV_ROWS) {
      expect(
        r.w4_seek,
        `W4 revert guard: natural MV read (${r.w4_seek}ms) is >1.5× the retired full scan (${r.w4_scan}ms) at ` +
        `${r.mvRows} MV rows — check its plan; flip BALANCE_MV_RANGE back if it regressed (quereus-workarounds.md W4).`,
      ).toBeLessThan(r.w4_scan * 1.5);
    } else {
      console.log(`  [W4] not asserted — MV only ${r.mvRows} rows (< ${W4_MIN_MV_ROWS}).`);
    }

    // W3 — the no-range-seek gap: `WHERE entity_id=? AND date<=?` seeks the entity then walks/filters the
    // range, so it scales with the table. When it returns in O(result), delete the month-bucket regimes.
    expect(
      r.w3_scan,
      `W3 tripwire: WHERE date<=? (${r.w3_naive}ms) ≤ full-scan+JS (${r.w3_scan}ms) — range seeks may work now; ` +
      `consider dropping the month-bucket decomposition (quereus-workarounds.md W3).`,
    ).toBeLessThan(r.w3_naive);

    // W5 revert guard — the balance-sheet horizon must stay a boundary read, far below a full scan.
    expect(
      r.w5_max,
      `W5 revert guard: max(txn.date) took ${r.w5_max}ms vs ${r.w5_scan}ms for a full read of txn — the index-boundary ` +
      `read regressed to a scan (quereus-workarounds.md W5; getBalanceSheet horizon).`,
    ).toBeLessThan(r.w5_scan * 0.25);

    // Ledger revert guard: the targeted O(account) read must materially beat the full-scan fallback. Same-run
    // ratio, drift-immune. If a typical account is no faster than the busiest (fallback) one, the targeted
    // path regressed to a full scan (service.ts getLedgerEntries — e.g. the multi-seek window changed).
    console.log(`  [ledger] targeted ${r.led_smallEntries}-entry acct ${r.led_small}ms  vs  fallback ${r.led_hugeEntries}-entry acct ${r.led_huge}ms`);
    expect(
      r.led_small,
      `ledger targeted read (${r.led_small}ms for ${r.led_smallEntries} entries) is not beating the full-scan ` +
      `fallback (${r.led_huge}ms for ${r.led_hugeEntries}) — the O(account) path may have regressed to O(table).`,
    ).toBeLessThan(r.led_huge * 0.5);
  });
});
