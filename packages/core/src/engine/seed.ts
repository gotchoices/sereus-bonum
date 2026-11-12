// Seeding new books: the base catalog (units + account groups) always; demo entities and transactions only
// when the app asks (SeedOptions). Called only when books are founded, never on a joining device.

import type { Database } from '@quereus/quereus';
import { run, get, nowIso } from './sql.js';
import { UNITS, ACCOUNT_GROUPS } from '../protocol/index.js';
import { HOME_ENTITY, HOME_ACCOUNTS, BIZ_ENTITY, BIZ_ACCOUNTS, DEBUG_TRANSACTIONS } from './demo.js';
import type { SeedOptions } from './host.js';

export async function seedBooks(db: Database, options: SeedOptions = {}): Promise<void> {
  const ts = nowIso();

  // Idempotent: only seed a genuinely empty catalog. On the IndexedDB store, DROP TABLE keeps the
  // underlying rows, so a rebuilt DB can still hold the seed — re-inserting would hit a duplicate PK.
  const existing = await get<{ c: number }>(db, 'SELECT count(*) as c FROM unit');
  if (existing && Number(existing.c) > 0) return;

  for (const u of UNITS) {
    await run(db, 'INSERT INTO unit (code, name, symbol, unit_type, display_divisor) VALUES (?, ?, ?, ?, ?)',
      [u.code, u.name, u.symbol, u.unitType, u.displayDivisor]);
  }

  // Account groups are ordered parent-first, satisfying the parent FK.
  for (const g of ACCOUNT_GROUPS) {
    await run(db, 'INSERT INTO account_group (id, name, account_type, parent_id, display_order) VALUES (?, ?, ?, ?, ?)',
      [g.id, g.name, g.accountType, g.parentId, g.displayOrder]);
  }

  if (!options.demoEntities) return;

  for (const ent of [HOME_ENTITY, BIZ_ENTITY]) {
    await run(db, 'INSERT INTO entity (id, name, description, base_unit, fiscal_year_end, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
      [ent.id, ent.name, ent.description, ent.baseUnit, ent.fiscalYearEnd, ts, ts]);
  }

  for (const [entityId, accounts] of [[HOME_ENTITY.id, HOME_ACCOUNTS], [BIZ_ENTITY.id, BIZ_ACCOUNTS]] as const) {
    for (const a of accounts) {
      await run(db, 'INSERT INTO account (id, entity_id, account_group_id, code, name, unit, is_active, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, 1, ?, ?)',
        [a.id, entityId, a.groupId, a.code, a.name, 'USD', ts, ts]);
    }
  }

  if (options.demoTransactions) {
    const periods = new Map<string, Set<string>>();
    for (const txn of DEBUG_TRANSACTIONS) {
      const period = txn.date.slice(0, 7);
      await run(db, 'INSERT INTO txn (id, entity_id, date, memo, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)',
        [txn.id, txn.entityId, txn.date, txn.memo, ts, ts]);
      for (let i = 0; i < txn.entries.length; i++) {
        const e = txn.entries[i];
        // entity_id / date / period are the entry's NOT NULL denormalizations of its txn (schema.qsql).
        await run(db, 'INSERT INTO entry (id, txn_id, entity_id, date, period, account_id, amount) VALUES (?, ?, ?, ?, ?, ?, ?)',
          [`${txn.id}-${i}`, txn.id, txn.entityId, txn.date, period, e.accountId, e.amount]);
      }
      if (!periods.has(txn.entityId)) periods.set(txn.entityId, new Set());
      periods.get(txn.entityId)!.add(period);
    }
    // The entity's recorded period set, as the data service maintains it on every write (W5).
    for (const [entityId, set] of periods) {
      await run(db, 'UPDATE entity SET entry_periods = ? WHERE id = ?', [[...set].sort().join(','), entityId]);
    }
  }
}
