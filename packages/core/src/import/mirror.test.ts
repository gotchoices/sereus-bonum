// Mirror: the entity is kept identical to its source (design/specs/domain/import.md § Mirror). Each case edits
// a small GnuCash book and checks that the next mirror follows: creates, updates in place, deletes orphans
// (including Bonum-made ones), follows account renames and moves, imports reconcile state, and writes nothing
// when nothing changed.
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { MemoryTableModule } from '@quereus/quereus';
import { createDataService, type QuereusDataService, type StorePlugin } from '../engine/index.js';
import { ImportService } from './index.js';
import { gnucashSource } from './gnucash/index.js';
import { xmldomParseXml } from '../testing/gnucash-sample.js';

interface Acct { id: string; name: string; type: string; parent?: string }
interface Split { id: string; acct: string; cents: number; rec?: 'n' | 'c' | 'y'; recDate?: string }
interface Txn { id: string; date: string; desc: string; splits: Split[] }

/** A one-currency GnuCash XML book. */
function book(accounts: Acct[], txns: Txn[]): string {
  const acct = (a: Acct) => `<gnc:account version="2.0.0"><act:name>${a.name}</act:name><act:id type="guid">${a.id}</act:id>`
    + `<act:type>${a.type}</act:type><act:commodity><cmdty:space>CURRENCY</cmdty:space><cmdty:id>USD</cmdty:id></act:commodity>`
    + (a.parent ? `<act:parent type="guid">${a.parent}</act:parent>` : '') + '</gnc:account>';
  const split = (s: Split) => `<trn:split><split:id type="guid">${s.id}</split:id>`
    + (s.rec ? `<split:reconciled-state>${s.rec}</split:reconciled-state>` : '')
    + (s.recDate ? `<split:reconcile-date><ts:date>${s.recDate} 10:59:00 +0000</ts:date></split:reconcile-date>` : '')
    + `<split:value>${s.cents}/100</split:value><split:quantity>${s.cents}/100</split:quantity><split:account type="guid">${s.acct}</split:account></trn:split>`;
  const txn = (t: Txn) => `<gnc:transaction version="2.0.0"><trn:id type="guid">${t.id}</trn:id>`
    + `<trn:currency><cmdty:space>CURRENCY</cmdty:space><cmdty:id>USD</cmdty:id></trn:currency>`
    + `<trn:date-posted><ts:date>${t.date} 10:59:00 +0000</ts:date></trn:date-posted><trn:description>${t.desc}</trn:description>`
    + `<trn:splits>${t.splits.map(split).join('')}</trn:splits></gnc:transaction>`;
  return `<?xml version="1.0" encoding="utf-8" ?>
<gnc-v2 xmlns:gnc="http://www.gnucash.org/XML/gnc" xmlns:act="http://www.gnucash.org/XML/act" xmlns:cmdty="http://www.gnucash.org/XML/cmdty"
  xmlns:split="http://www.gnucash.org/XML/split" xmlns:trn="http://www.gnucash.org/XML/trn" xmlns:ts="http://www.gnucash.org/XML/ts">
<gnc:book version="2.0.0">
<gnc:commodity version="2.0.0"><cmdty:space>CURRENCY</cmdty:space><cmdty:id>USD</cmdty:id><cmdty:fraction>100</cmdty:fraction></gnc:commodity>
${accounts.map(acct).join('\n')}
${txns.map(txn).join('\n')}
</gnc:book></gnc-v2>`;
}

const ROOT: Acct = { id: 'root', name: 'Root Account', type: 'ROOT' };
const CHECKING: Acct = { id: 'chk', name: 'Checking', type: 'BANK', parent: 'root' };
const SALARY: Acct = { id: 'sal', name: 'Salary', type: 'INCOME', parent: 'root' };
const GIFTS: Acct = { id: 'gift', name: 'Gifts', type: 'INCOME', parent: 'root' };
const pay = (id: string, date: string, cents: number, rec?: Split['rec'], recDate?: string): Txn => ({
  id, date, desc: `Pay ${id}`, splits: [
    { id: `${id}-a`, acct: 'chk', cents, rec, recDate },
    { id: `${id}-b`, acct: 'sal', cents: -cents },
  ],
});

const memoryStore: StorePlugin = async () => ({ vtables: [{ name: 'store', module: new MemoryTableModule() }] });

describe('ImportService mirror', () => {
  let ds: QuereusDataService;
  let imports: ImportService;
  let entityId: string;

  const mirror = async (xml: string) => {
    const parsed = await imports.parse('book.gnucash', new TextEncoder().encode(xml));
    const r = await imports.sync(parsed, entityId ? { entityId } : { entityName: 'Mirror' }, 'mirror');
    entityId = r.entityId;
    return r;
  };
  const counts = (r: Awaited<ReturnType<typeof mirror>>) => ({
    created: r.transactionsImported, updated: r.transactionsUpdated, deleted: r.transactionsDeleted,
    unchanged: r.transactionsDuplicate, accountsCreated: r.accountsCreated, accountsUpdated: r.accountsUpdated,
    accountsDeleted: r.accountsDeleted,
  });
  const accountId = async (name: string) => (await ds.getAccounts(entityId)).find((a) => a.name === name)?.id;
  const balance = async (name: string) => {
    const bs = await ds.getBalanceSheet(entityId, '2099-12-31');
    return bs.accountBalances.find((a) => a.accountName === name)?.balance ?? 0;
  };

  beforeEach(async () => {
    ds = createDataService({ store: { kind: 'local', plugin: async () => memoryStore, config: {} } });
    await ds.initialize();
    imports = new ImportService({ data: async () => ds, sources: [gnucashSource({ parseXml: xmldomParseXml })] });
    entityId = '';
    await mirror(book([ROOT, CHECKING, SALARY], [pay('t1', '2024-01-15', 100000), pay('t2', '2024-02-15', 50000)]));
  });
  afterEach(async () => { await ds.close(); });

  it('writes nothing for an unchanged source', async () => {
    const r = await mirror(book([ROOT, CHECKING, SALARY], [pay('t1', '2024-01-15', 100000), pay('t2', '2024-02-15', 50000)]));
    expect(counts(r)).toEqual({ created: 0, updated: 0, deleted: 0, unchanged: 2, accountsCreated: 0, accountsUpdated: 0, accountsDeleted: 0 });
  });

  it('replaces a changed transaction under its existing id, and adds a new one', async () => {
    const before = (await ds.getTransactions(entityId)).find((t) => t.sourceId === 't1')!;
    const r = await mirror(book([ROOT, CHECKING, SALARY],
      [pay('t1', '2024-01-16', 120000), pay('t2', '2024-02-15', 50000), pay('t3', '2024-03-15', 7000)]));
    expect(counts(r)).toMatchObject({ created: 1, updated: 1, deleted: 0, unchanged: 1 });
    const after = (await ds.getTransactions(entityId)).find((t) => t.sourceId === 't1')!;
    expect(after.id).toBe(before.id);
    expect(after.date).toBe('2024-01-16');
    expect(Math.abs(await balance('Checking'))).toBe(120000 + 50000 + 7000);
  });

  it('deletes transactions the source no longer has, and ones made in Bonum', async () => {
    await ds.createTransaction({ entityId, date: '2024-04-01', memo: 'typed in Bonum' },
      [{ accountId: (await accountId('Checking'))!, amount: 999 }, { accountId: (await accountId('Salary'))!, amount: -999 }]);
    const r = await mirror(book([ROOT, CHECKING, SALARY], [pay('t2', '2024-02-15', 50000)]));
    expect(counts(r)).toMatchObject({ created: 0, updated: 0, deleted: 2, unchanged: 1 });
    expect((await ds.getTransactions(entityId)).map((t) => t.sourceId)).toEqual(['t2']);
    expect(Math.abs(await balance('Checking'))).toBe(50000);
  });

  it('follows an account rename, and deletes an account the source dropped', async () => {
    const chk = await accountId('Checking');
    const withGifts = await mirror(book([ROOT, CHECKING, SALARY, GIFTS],
      [pay('t1', '2024-01-15', 100000), pay('t2', '2024-02-15', 50000),
        { id: 'g1', date: '2024-05-01', desc: 'Gift', splits: [{ id: 'g1-a', acct: 'chk', cents: 500 }, { id: 'g1-b', acct: 'gift', cents: -500 }] }]));
    expect(counts(withGifts)).toMatchObject({ created: 1, accountsCreated: 1 });

    const r = await mirror(book([ROOT, { ...CHECKING, name: 'Chequing' }, SALARY],
      [pay('t1', '2024-01-15', 100000), pay('t2', '2024-02-15', 50000)]));
    expect(counts(r)).toMatchObject({ deleted: 1, accountsUpdated: 1, accountsDeleted: 1 });
    expect(await accountId('Chequing')).toBe(chk); // renamed in place, not recreated
    expect(await accountId('Gifts')).toBeUndefined();
  });

  it('follows an account moved under another account', async () => {
    // (An account becomes a Bonum account only once a transaction uses it — the import's rule — so give it one.)
    const SAVINGS: Acct = { id: 'sav', name: 'Savings', type: 'BANK', parent: 'root' };
    const save: Txn = { id: 's1', date: '2024-03-01', desc: 'Save', splits: [{ id: 's1-a', acct: 'sav', cents: 1000 }, { id: 's1-b', acct: 'chk', cents: -1000 }] };
    await mirror(book([ROOT, CHECKING, SALARY, SAVINGS], [pay('t1', '2024-01-15', 100000), pay('t2', '2024-02-15', 50000), save]));
    const r = await mirror(book([ROOT, CHECKING, SALARY, { ...SAVINGS, parent: 'chk' }],
      [pay('t1', '2024-01-15', 100000), pay('t2', '2024-02-15', 50000), save]));
    expect(r.accountsUpdated).toBe(1);
    const savings = (await ds.getAccounts(entityId)).find((a) => a.name === 'Savings')!;
    expect(savings.parentId).toBe(await accountId('Checking'));
  });

  it('imports the source reconcile state, and follows changes to it', async () => {
    let r = await mirror(book([ROOT, CHECKING, SALARY], [pay('t1', '2024-01-15', 100000, 'c'), pay('t2', '2024-02-15', 50000)]));
    expect(counts(r)).toMatchObject({ updated: 1, unchanged: 1 });
    const stateOf = async (src: string) => (await ds.getEntriesForEntity(entityId)).find((e) => e.sourceId === src);
    expect(await stateOf('t1-a')).toMatchObject({ sourceReconcileState: 'CLEARED', sourceReconcileDate: undefined });

    r = await mirror(book([ROOT, CHECKING, SALARY], [pay('t1', '2024-01-15', 100000, 'y', '2024-01-31'), pay('t2', '2024-02-15', 50000)]));
    expect(counts(r)).toMatchObject({ updated: 1, unchanged: 1 });
    expect(await stateOf('t1-a')).toMatchObject({ sourceReconcileState: 'RECONCILED', sourceReconcileDate: '2024-01-31' });
    expect((await stateOf('t1-b'))?.sourceReconcileState).toBeUndefined();
  });
});
