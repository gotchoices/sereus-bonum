// The engine in plain Node: the real DataService over Quereus, with Quereus's in-memory table module standing in
// for a persistent store. Proves the engine is platform-free at runtime, not just at compile time, and gives it
// fast tests that don't need a browser. Persistence (rehydrate, schema versions) is covered by the web
// regression suite until the CLI's LevelDB store arrives (J4).
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { MemoryTableModule } from '@quereus/quereus';
import { createDataService, type QuereusDataService, type StorePlugin } from './index.js';

const memoryStore: StorePlugin = async () => ({ vtables: [{ name: 'store', module: new MemoryTableModule() }] });

describe('engine on an in-memory store', () => {
  let ds: QuereusDataService;

  beforeEach(async () => {
    ds = createDataService({ store: { kind: 'local', plugin: async () => memoryStore, config: {} } });
    await ds.initialize();
  });
  afterEach(async () => { await ds.close(); });

  it('founds new books with the base catalog and no demo entities', async () => {
    expect((await ds.getUnits()).map((u) => u.code)).toContain('USD');
    expect((await ds.getAccountGroups()).length).toBeGreaterThan(10);
    expect(await ds.getEntities()).toEqual([]);
  });

  it('records a balanced transaction and reports it on the balance sheet, before and after its date', async () => {
    const entity = await ds.createEntity({ name: 'Test', baseUnit: 'USD' });
    const groups = await ds.getAccountGroups();
    const group = (type: string) => groups.find((g) => g.accountType === type && !g.parentId)!.id;
    const cash = await ds.createAccount({ entityId: entity.id, accountGroupId: group('ASSET'), name: 'Cash', unit: 'USD', isActive: true });
    const pay = await ds.createAccount({ entityId: entity.id, accountGroupId: group('INCOME'), name: 'Salary', unit: 'USD', isActive: true });

    await ds.createTransaction({ entityId: entity.id, date: '2024-03-15', memo: 'Paycheck' },
      [{ accountId: cash.id, amount: 100000 }, { accountId: pay.id, amount: -100000 }]);
    await expect(ds.createTransaction({ entityId: entity.id, date: '2024-03-16' },
      [{ accountId: cash.id, amount: 1 }, { accountId: pay.id, amount: 2 }])).rejects.toThrow();

    const balanceOf = async (asOf: string) =>
      (await ds.getBalanceSheet(entity.id, asOf)).accountBalances.find((a) => a.accountId === cash.id)?.balance ?? 0;
    expect(Math.abs(await balanceOf('2024-12-31'))).toBe(100000);
    expect(await balanceOf('2024-03-14')).toBe(0);
    expect((await ds.getEntity(entity.id))?.entryPeriods).toEqual(['2024-03']);
  });

  it('seeds the demo entities only when asked', async () => {
    const demo = createDataService({
      store: { kind: 'local', plugin: async () => memoryStore, config: {} },
      seed: { demoEntities: true, demoTransactions: true },
    });
    await demo.initialize();
    const names = (await demo.getEntities()).map((e) => e.name).sort();
    expect(names).toEqual(['Home Finance', 'Small Business']);
    for (const e of await demo.getEntities()) {
      const bs = await demo.getBalanceSheet(e.id);
      expect(Math.round(bs.totalAssets - (bs.totalLiabilities + bs.totalEquity + bs.totalIncome - bs.totalExpense))).toBe(0);
    }
    await demo.close();
  });
});
