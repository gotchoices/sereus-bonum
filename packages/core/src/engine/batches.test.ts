import { describe, it, expect } from 'vitest';
import { splitForCommits } from './batches.js';
import type { BulkImportData, Entry, Transaction } from '../model/index.js';

const txn = (id: string, memo = ''): Transaction => ({ id, entityId: 'e', date: '2024-01-01', memo, createdAt: '', updatedAt: '' });
const legs = (t: string): Entry[] => [
  { id: `${t}-a`, transactionId: t, accountId: 'a1', amount: 100 },
  { id: `${t}-b`, transactionId: t, accountId: 'a2', amount: -100 },
];

function book(n: number, memoBytes = 300): BulkImportData {
  const transactions = Array.from({ length: n }, (_, i) => txn(`t${i}`, 'm'.repeat(memoBytes)));
  return {
    units: [{ code: 'USD', name: 'Dollar', unitType: 'FIAT', displayDivisor: 100 }],
    accounts: [{ id: 'a1', entityId: 'e', accountGroupId: 'g', name: 'A1', unit: 'USD', isActive: true, createdAt: '', updatedAt: '' },
      { id: 'a2', entityId: 'e', accountGroupId: 'g', parentId: 'a1', name: 'A2', unit: 'USD', isActive: true, createdAt: '', updatedAt: '' }],
    transactions,
    entries: transactions.flatMap((t) => legs(t.id)),
    deleteTransactionIds: ['t3', 'gone1', 'gone2'],
    rates: [{ id: 'r1', date: '2024-01-01', unitA: 'X', unitB: 'USD', rateNumerator: 1, rateDenominator: 1, source: 'MARKET' }],
  };
}

describe('splitForCommits', () => {
  it('leaves a local write as the one batch it was', () => {
    const data = book(10);
    expect(splitForCommits(data, Infinity)).toEqual([data]);
  });

  it('keeps every row exactly once, each batch within budget, accounts first', () => {
    const data = book(500);
    const budget = 20_000;
    const batches = splitForCommits(data, budget);
    expect(batches.length).toBeGreaterThan(5);
    const all = <T>(pick: (b: BulkImportData) => T[] | undefined) => batches.flatMap((b) => pick(b) ?? []);
    expect(all((b) => b.transactions).map((t) => t.id)).toEqual(data.transactions.map((t) => t.id));
    expect(all((b) => b.entries)).toHaveLength(data.entries.length);
    expect(all((b) => b.accounts).map((a) => a.id)).toEqual(['a1', 'a2']);
    expect(all((b) => b.deleteTransactionIds).sort()).toEqual(['gone1', 'gone2', 't3']);
    expect(all((b) => b.rates)).toHaveLength(1);
    expect(batches[0].accounts.length).toBe(2);
    for (const b of batches) expect(JSON.stringify([b.transactions, b.entries]).length).toBeLessThan(budget * 1.2);
  });

  it('keeps each transaction with its entries, and a replaced one with its own delete', () => {
    for (const b of splitForCommits(book(500), 20_000)) {
      const ids = new Set(b.transactions.map((t) => t.id));
      for (const e of b.entries) expect(ids.has(e.transactionId)).toBe(true);
      if (ids.has('t3')) expect(b.deleteTransactionIds).toContain('t3');
    }
  });
});
