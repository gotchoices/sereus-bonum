// Part-C regression: correctness + query economy on the REAL quereus-local (IndexedDB) backend.
// See design/specs/web/global/testing.md (Part C) and docs/quereus-workarounds.md.
import { test, expect } from '@playwright/test';
import { waitForProbe, seedBooks } from '../support/harness';

// Minimal in-page probe typings (window.__bonum is installed only under `vite dev`). NOTE: this type is
// used ONLY for the `window` cast inside page.evaluate — the callbacks run in the browser, so nothing from
// Node module scope (helpers, closures) is available there.
type Probe = {
  getDataService: () => Promise<{
    getBalanceSheet: (entityId: string, endDate?: string, startDate?: string) => Promise<{
      totalAssets: number; totalLiabilities: number; totalEquity: number; totalIncome: number; totalExpense: number;
    }>;
    getLedgerEntries: (accountId: string, opts?: { sortOrder?: 'oldest' | 'newest' }) => Promise<Array<{ runningBalance: number }>>;
  }>;
  rawQuery: (sql: string, params?: unknown[]) => Promise<Record<string, unknown>[]>;
  resetQueryStats: () => Promise<void>;
  getQueryStats: () => Promise<{ queries: number; rows: number }>;
};
type Win = { __bonum: Probe };

test.describe('quereus-local regression', () => {
  test('balance sheet balances and account balance == ledger sum (real IndexedDB)', async ({ page }) => {
    await waitForProbe(page);
    const eid = await seedBooks(page, 'books-100.json');

    const r = await page.evaluate(async (entityId) => {
      const api = (window as unknown as Win).__bonum;
      const ds = await api.getDataService();

      const bs = await ds.getBalanceSheet(entityId);
      // Presented (credit-normal) balance-sheet identity: Assets − (Liab + Equity + Income − Expense) ≈ 0.
      const identity = bs.totalAssets - (bs.totalLiabilities + bs.totalEquity + bs.totalIncome - bs.totalExpense);

      // The busiest account's running ledger balance must equal a raw SUM of its entries.
      const busiest = (await api.rawQuery(
        `select account_id, count(*) c from entry where entity_id = ? group by account_id order by c desc limit 1`,
        [entityId],
      ))[0] as { account_id: string };
      const led = await ds.getLedgerEntries(busiest.account_id, { sortOrder: 'oldest' });
      const running = led.length ? led[led.length - 1].runningBalance : 0;
      const rawSum = Number((await api.rawQuery(
        `select sum(amount) s from entry where account_id = ?`, [busiest.account_id],
      ))[0].s);

      return { identity, running, rawSum };
    }, eid);

    expect(Math.abs(r.identity), 'balance sheet identity').toBeLessThan(1);
    expect(Math.abs(r.running - r.rawSum), 'ledger running balance == raw SUM').toBeLessThan(1);
  });

  // Future-dated entries (real books carry some — Kyle's investment books have entries dated 2028). The
  // current-balance MV sums every entry regardless of date, so a past/as-of-today balance sheet must walk its
  // backward tail out to the LATEST entry date (the horizon) and subtract them. The horizon is read live as
  // max(txn.date) (W5 revert); this pins that a future entry is excluded before its date, included after,
  // and that deleting it brings every figure back (the old raised-only column would keep a stale horizon).
  test('future-dated entries: excluded before their date, included after, gone after delete', async ({ page }) => {
    await waitForProbe(page);
    const eid = await seedBooks(page, 'books-100.json');

    const r = await page.evaluate(async (entityId) => {
      type AB = { accountId: string; balance: number };
      const api = (window as unknown as Win).__bonum;
      const ds = await api.getDataService() as unknown as {
        getBalanceSheet: (e: string, end?: string) => Promise<{ accountBalances: AB[] }>;
        createTransaction: (t: Record<string, unknown>, e: Array<Record<string, unknown>>) => Promise<{ id: string }>;
        deleteTransaction: (id: string) => Promise<void>;
      };
      const byAcct = (bs: { accountBalances: AB[] }) => new Map(bs.accountBalances.map((a) => [a.accountId, a.balance]));
      const today = new Date().toISOString().slice(0, 10);
      const [a, b] = (await api.rawQuery(
        `select account_id from entry where entity_id = ? group by account_id order by count(*) desc limit 2`, [entityId],
      )).map((x) => x.account_id as string);

      const baseToday = byAcct(await ds.getBalanceSheet(entityId, today));
      const baseFuture = byAcct(await ds.getBalanceSheet(entityId, '2035-12-31'));
      const txn = await ds.createTransaction(
        { entityId, date: '2035-06-15', memo: 'future-dated regression probe' },
        [{ accountId: a, amount: 12345 }, { accountId: b, amount: -12345 }],
      );
      const afterToday = byAcct(await ds.getBalanceSheet(entityId, today));
      const afterFuture = byAcct(await ds.getBalanceSheet(entityId, '2035-12-31'));
      await ds.deleteTransaction(txn.id);
      const deletedToday = byAcct(await ds.getBalanceSheet(entityId, today));
      const deletedFuture = byAcct(await ds.getBalanceSheet(entityId, '2035-12-31'));

      const d = (m: Map<string, number>, base: Map<string, number>, k: string) => Math.abs((m.get(k) ?? 0) - (base.get(k) ?? 0));
      return {
        todayDelta: d(afterToday, baseToday, a) + d(afterToday, baseToday, b),       // must be 0: not yet dated
        futureDeltaA: d(afterFuture, baseFuture, a), futureDeltaB: d(afterFuture, baseFuture, b), // each 12345
        deletedDelta: d(deletedToday, baseToday, a) + d(deletedToday, baseToday, b)
          + d(deletedFuture, baseFuture, a) + d(deletedFuture, baseFuture, b),       // must be 0 again
      };
    }, eid);

    expect(r.todayDelta, 'a 2035 entry must not appear in an as-of-today balance sheet').toBe(0);
    expect(r.futureDeltaA, 'the 2035 entry appears once its date is reached').toBe(12345);
    expect(r.futureDeltaB, 'the 2035 entry appears once its date is reached').toBe(12345);
    expect(r.deletedDelta, 'deleting the future entry restores every figure').toBe(0);
  });

  // Income statement = P(end) − P(start−1) for INCOME/EXPENSE accounts (A/L/E stay cumulative). The two
  // ranges hit both prefix-reader regimes in getBalanceSheet: >12 months before the books' horizon reads
  // the monthly MV forward; within the last year reads current-balance-minus-tail backward. Each account's
  // period figure must equal a raw SUM of its own entries dated inside the range — not its all-time total
  // (the old "income statement ignores its date range" bug, STATUS § H).
  test('income statement honors its date range in both prefix regimes', async ({ page }) => {
    await waitForProbe(page);
    const eid = await seedBooks(page, 'books-1000.json'); // 2020-01-01 → 2021-02-23

    const r = await page.evaluate(async (entityId) => {
      type AB = { accountId: string; accountType: string; balance: number; nativeBalance?: number };
      const api = (window as unknown as Win).__bonum;
      const ds = await api.getDataService() as unknown as {
        getBalanceSheet: (e: string, end?: string, start?: string) => Promise<{ accountBalances: AB[] }>;
      };
      const ranges = [['2020-02-01', '2020-03-31'], ['2021-01-01', '2021-01-31']];
      const out: { range: string; checked: number; bad: string[] }[] = [];
      for (const [start, end] of ranges) {
        const bs = await ds.getBalanceSheet(entityId, end, start);
        const bad: string[] = []; let checked = 0;
        for (const a of bs.accountBalances) {
          if (a.accountType !== 'INCOME' && a.accountType !== 'EXPENSE') continue;
          const truth = Number((await api.rawQuery(
            `select coalesce(sum(amount), 0) s from entry where account_id = ? and date >= ? and date <= ?`,
            [a.accountId, start, end],
          ))[0].s);
          const got = a.nativeBalance ?? a.balance; // presented sign may be flipped (credit-normal) — compare magnitudes
          checked++;
          if (Math.abs(Math.abs(got) - Math.abs(truth)) > 0.5) bad.push(`${a.accountId}: got ${got}, period SUM ${truth}`);
        }
        out.push({ range: `${start}..${end}`, checked, bad });
      }
      return out;
    }, eid);

    for (const x of r) {
      expect(x.checked, `${x.range}: income/expense accounts present`).toBeGreaterThan(0);
      expect(x.bad, `${x.range}: period figures must equal in-range SUMs`).toEqual([]);
    }
  });

  test('getLedgerEntries query count is independent of ledger size', async ({ page }) => {
    await waitForProbe(page);

    // Measure how many SQL queries getLedgerEntries issues, for a small and a 10× larger book. A per-row
    // query sneaking back in would make this scale with rows; the guard is that the count is IDENTICAL.
    const countFor = async (fixtureName: string): Promise<number> => {
      const eid = await seedBooks(page, fixtureName);
      return page.evaluate(async (entityId) => {
        const api = (window as unknown as Win).__bonum;
        const ds = await api.getDataService();
        const busiest = (await api.rawQuery(
          `select account_id, count(*) c from entry where entity_id = ? group by account_id order by c desc limit 1`,
          [entityId],
        ))[0] as { account_id: string };
        await api.resetQueryStats();
        await ds.getLedgerEntries(busiest.account_id, { sortOrder: 'newest' });
        return (await api.getQueryStats()).queries;
      }, eid);
    };

    const small = await countFor('books-100.json'); // ~200 entries
    const large = await countFor('books-1000.json'); // ~2000 entries

    expect(large, 'query count must not scale with ledger size').toBe(small);
    expect(small, 'ledger read should be a small constant number of queries').toBeLessThanOrEqual(10);
  });
});
