// Demo data seeding
// Templates have structure but no transactions
// Debug mode adds sample transactions for testing VBS

import type { Database } from 'sql.js';
import { UNITS, ACCOUNT_GROUPS } from '@bonum/core';
import { HOME_ENTITY, HOME_ACCOUNTS, BIZ_ENTITY, BIZ_ACCOUNTS, DEBUG_TRANSACTIONS } from '@bonum/core/engine';

const NOW = new Date().toISOString();

// =============================================================================
// Seed functions
// =============================================================================

export function seedDemoData(db: Database): void {
  // Insert units
  for (const u of UNITS) {
    db.run(
      `INSERT OR IGNORE INTO unit (code, name, symbol, unit_type, display_divisor)
       VALUES (?, ?, ?, ?, ?)`,
      [u.code, u.name, u.symbol, u.unitType, u.displayDivisor]
    );
  }
  
  // Insert account groups (parent groups first due to FK constraint)
  for (const g of ACCOUNT_GROUPS) {
    db.run(
      `INSERT OR IGNORE INTO account_group (id, name, account_type, parent_id, display_order)
       VALUES (?, ?, ?, ?, ?)`,
      [g.id, g.name, g.accountType, g.parentId, g.displayOrder]
    );
  }
  
  // Insert Home entity
  db.run(
    `INSERT OR IGNORE INTO entity (id, name, description, base_unit, fiscal_year_end, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
    [HOME_ENTITY.id, HOME_ENTITY.name, HOME_ENTITY.description, HOME_ENTITY.baseUnit, HOME_ENTITY.fiscalYearEnd, NOW, NOW]
  );
  
  // Insert Home accounts
  for (const a of HOME_ACCOUNTS) {
    db.run(
      `INSERT OR IGNORE INTO account (id, entity_id, account_group_id, code, name, unit, is_active, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, 1, ?, ?)`,
      [a.id, HOME_ENTITY.id, a.groupId, a.code, a.name, 'USD', NOW, NOW]
    );
  }
  
  // Insert Business entity
  db.run(
    `INSERT OR IGNORE INTO entity (id, name, description, base_unit, fiscal_year_end, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
    [BIZ_ENTITY.id, BIZ_ENTITY.name, BIZ_ENTITY.description, BIZ_ENTITY.baseUnit, BIZ_ENTITY.fiscalYearEnd, NOW, NOW]
  );
  
  // Insert Business accounts
  for (const a of BIZ_ACCOUNTS) {
    db.run(
      `INSERT OR IGNORE INTO account (id, entity_id, account_group_id, code, name, unit, is_active, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, 1, ?, ?)`,
      [a.id, BIZ_ENTITY.id, a.groupId, a.code, a.name, 'USD', NOW, NOW]
    );
  }
}

export function seedDebugTransactions(db: Database): void {
  for (const txn of DEBUG_TRANSACTIONS) {
    // Insert transaction
    db.run(
      `INSERT OR IGNORE INTO txn (id, entity_id, date, memo, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?)`,
      [txn.id, txn.entityId, txn.date, txn.memo, NOW, NOW]
    );
    
    // Insert entries
    for (let i = 0; i < txn.entries.length; i++) {
      const e = txn.entries[i];
      db.run(
        `INSERT OR IGNORE INTO entry (id, txn_id, account_id, amount)
         VALUES (?, ?, ?, ?)`,
        [`${txn.id}-${i}`, txn.id, e.accountId, e.amount]
      );
    }
  }
}

