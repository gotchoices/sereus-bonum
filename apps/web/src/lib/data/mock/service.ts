// SQLite implementation of DataService
// See: design/specs/web/global/data-backend.md

import type { 
  DataService, 
  Entity, EntityInput,
  AccountGroup, AccountGroupInput,
  Account, AccountInput,
  Transaction, TransactionInput,
  Entry, EntryInput,
  Unit, UnitInput,
  Exchange, ExchangeInput, Valuation,
  BalanceSheetData, GroupBalance, AccountBalance,
  LedgerEntry, SplitEntry,
  AccountType, BulkImportData
} from '../types';
import { NORMAL_BALANCE } from '../types';
import { getDb, saveDb, closeDb, uuid, now } from './sqlite';
import type { Database } from 'sql.js';
import { valueReport, assertBalanced } from '$lib/report/convert';
import type { NativeAccountBalance } from '$lib/report/convert';
import { log } from '$lib/logger';

class SqliteDataService implements DataService {
  private db: Database | null = null;
  
  async initialize(): Promise<void> {
    this.db = await getDb();
  }
  
  async close(): Promise<void> {
    closeDb();
    this.db = null;
  }
  
  private getDb(): Database {
    if (!this.db) throw new Error('Database not initialized. Call initialize() first.');
    return this.db;
  }
  
  private save(): void {
    saveDb(this.db!);
  }
  
  // ===========================================================================
  // Entities
  // ===========================================================================
  
  async getEntities(): Promise<Entity[]> {
    const rows = this.getDb().exec(`
      SELECT id, name, description, fiscal_year_end, base_unit, 
             default_costing_method, created_at, updated_at,
             reckoning_units, entry_periods
      FROM entity ORDER BY name
    `);
    if (!rows.length) return [];
    return rows[0].values.map(this.rowToEntity);
  }
  
  async getEntity(id: string): Promise<Entity | null> {
    const rows = this.getDb().exec(`
      SELECT id, name, description, fiscal_year_end, base_unit,
             default_costing_method, created_at, updated_at,
             reckoning_units, entry_periods
      FROM entity WHERE id = ?
    `, [id]);
    if (!rows.length || !rows[0].values.length) return null;
    return this.rowToEntity(rows[0].values[0]);
  }
  
  async createEntity(data: EntityInput): Promise<Entity> {
    const id = uuid();
    const ts = now();
    this.getDb().run(`
      INSERT INTO entity (id, name, description, fiscal_year_end, base_unit,
                          default_costing_method, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `, [id, data.name, data.description ?? null, data.fiscalYearEnd ?? null,
        data.baseUnit, data.defaultCostingMethod ?? null, ts, ts]);
    this.save();
    return (await this.getEntity(id))!;
  }
  
  async updateEntity(id: string, data: Partial<EntityInput>): Promise<Entity> {
    const existing = await this.getEntity(id);
    if (!existing) throw new Error(`Entity not found: ${id}`);
    
    const updates: string[] = [];
    const values: (string | null)[] = [];
    
    if (data.name !== undefined) { updates.push('name = ?'); values.push(data.name); }
    if (data.description !== undefined) { updates.push('description = ?'); values.push(data.description ?? null); }
    if (data.fiscalYearEnd !== undefined) { updates.push('fiscal_year_end = ?'); values.push(data.fiscalYearEnd ?? null); }
    if (data.baseUnit !== undefined) { updates.push('base_unit = ?'); values.push(data.baseUnit); }
    if (data.defaultCostingMethod !== undefined) { updates.push('default_costing_method = ?'); values.push(data.defaultCostingMethod ?? null); }
    
    updates.push('updated_at = ?');
    values.push(now());
    values.push(id);
    
    this.getDb().run(`UPDATE entity SET ${updates.join(', ')} WHERE id = ?`, values);
    this.save();
    return (await this.getEntity(id))!;
  }
  
  async deleteEntity(id: string): Promise<void> {
    // Manual cascade (FK ON DELETE CASCADE isn't enforced with sql.js's default foreign_keys=OFF).
    const db = this.getDb();
    db.run('DELETE FROM entry WHERE account_id IN (SELECT id FROM account WHERE entity_id = ?)', [id]);
    db.run('DELETE FROM txn WHERE entity_id = ?', [id]);
    db.run('DELETE FROM account WHERE entity_id = ?', [id]);
    db.run('DELETE FROM entity WHERE id = ?', [id]);
    this.save();
  }
  
  private rowToEntity(row: unknown[]): Entity {
    return {
      id: row[0] as string,
      name: row[1] as string,
      description: row[2] as string | undefined,
      fiscalYearEnd: row[3] as string | undefined,
      baseUnit: row[4] as string,
      defaultCostingMethod: row[5] as Entity['defaultCostingMethod'],
      reckoningUnits: row[8] ? String(row[8]).split(',').filter(Boolean) : undefined,
      entryPeriods: row[9] ? String(row[9]).split(',').filter(Boolean) : undefined,
      createdAt: row[6] as string,
      updatedAt: row[7] as string,
    };
  }
  
  // ===========================================================================
  // Account Groups
  // ===========================================================================
  
  async getAccountGroups(): Promise<AccountGroup[]> {
    const rows = this.getDb().exec(`
      SELECT id, name, account_type, parent_id, description, display_order
      FROM account_group ORDER BY display_order, name
    `);
    if (!rows.length) return [];
    return rows[0].values.map(this.rowToAccountGroup);
  }
  
  async getAccountGroup(id: string): Promise<AccountGroup | null> {
    const rows = this.getDb().exec(`
      SELECT id, name, account_type, parent_id, description, display_order
      FROM account_group WHERE id = ?
    `, [id]);
    if (!rows.length || !rows[0].values.length) return null;
    return this.rowToAccountGroup(rows[0].values[0]);
  }
  
  async createAccountGroup(data: AccountGroupInput): Promise<AccountGroup> {
    const id = uuid();
    this.getDb().run(`
      INSERT INTO account_group (id, name, account_type, parent_id, description, display_order)
      VALUES (?, ?, ?, ?, ?, ?)
    `, [id, data.name, data.accountType, data.parentId ?? null, data.description ?? null, data.displayOrder ?? null]);
    this.save();
    return (await this.getAccountGroup(id))!;
  }
  
  async updateAccountGroup(id: string, data: Partial<AccountGroupInput>): Promise<AccountGroup> {
    const updates: string[] = [];
    const values: (string | number | null)[] = [];
    
    if (data.name !== undefined) { updates.push('name = ?'); values.push(data.name); }
    if (data.accountType !== undefined) { updates.push('account_type = ?'); values.push(data.accountType); }
    if (data.parentId !== undefined) { updates.push('parent_id = ?'); values.push(data.parentId ?? null); }
    if (data.description !== undefined) { updates.push('description = ?'); values.push(data.description ?? null); }
    if (data.displayOrder !== undefined) { updates.push('display_order = ?'); values.push(data.displayOrder ?? null); }
    
    values.push(id);
    this.getDb().run(`UPDATE account_group SET ${updates.join(', ')} WHERE id = ?`, values);
    this.save();
    return (await this.getAccountGroup(id))!;
  }
  
  async deleteAccountGroup(id: string): Promise<void> {
    this.getDb().run('DELETE FROM account_group WHERE id = ?', [id]);
    this.save();
  }
  
  private rowToAccountGroup(row: unknown[]): AccountGroup {
    return {
      id: row[0] as string,
      name: row[1] as string,
      accountType: row[2] as AccountType,
      parentId: row[3] as string | undefined,
      description: row[4] as string | undefined,
      displayOrder: row[5] as number | undefined,
    };
  }
  
  // ===========================================================================
  // Accounts
  // ===========================================================================
  
  async getAccounts(entityId: string): Promise<Account[]> {
    const rows = this.getDb().exec(`
      SELECT id, entity_id, account_group_id, parent_id, code, name, description,
             unit, costing_method, closed_date, partner_id, linked_account_id,
             is_active, created_at, updated_at, source_id
      FROM account WHERE entity_id = ? ORDER BY code, name
    `, [entityId]);
    if (!rows.length) return [];
    return rows[0].values.map(this.rowToAccount);
  }
  
  async getAccount(id: string): Promise<Account | null> {
    const rows = this.getDb().exec(`
      SELECT id, entity_id, account_group_id, parent_id, code, name, description,
             unit, costing_method, closed_date, partner_id, linked_account_id,
             is_active, created_at, updated_at, source_id
      FROM account WHERE id = ?
    `, [id]);
    if (!rows.length || !rows[0].values.length) return null;
    return this.rowToAccount(rows[0].values[0]);
  }
  
  async createAccount(data: AccountInput): Promise<Account> {
    const id = uuid();
    const ts = now();
    this.getDb().run(`
      INSERT INTO account (id, entity_id, account_group_id, parent_id, code, name,
                           description, unit, costing_method, closed_date, partner_id,
                           linked_account_id, is_active, source_id, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `, [id, data.entityId, data.accountGroupId, data.parentId ?? null, data.code ?? null,
        data.name, data.description ?? null, data.unit, data.costingMethod ?? null,
        data.closedDate ?? null, data.partnerId ?? null, data.linkedAccountId ?? null,
        data.isActive ? 1 : 0, data.sourceId ?? null, ts, ts]);
    this.save();
    return (await this.getAccount(id))!;
  }
  
  async updateAccount(id: string, data: Partial<AccountInput>): Promise<Account> {
    const updates: string[] = [];
    const values: (string | number | null)[] = [];
    
    if (data.accountGroupId !== undefined) { updates.push('account_group_id = ?'); values.push(data.accountGroupId); }
    if (data.parentId !== undefined) { updates.push('parent_id = ?'); values.push(data.parentId ?? null); }
    if (data.code !== undefined) { updates.push('code = ?'); values.push(data.code ?? null); }
    if (data.name !== undefined) { updates.push('name = ?'); values.push(data.name); }
    if (data.description !== undefined) { updates.push('description = ?'); values.push(data.description ?? null); }
    if (data.unit !== undefined) { updates.push('unit = ?'); values.push(data.unit); }
    if (data.costingMethod !== undefined) { updates.push('costing_method = ?'); values.push(data.costingMethod ?? null); }
    if (data.closedDate !== undefined) { updates.push('closed_date = ?'); values.push(data.closedDate ?? null); }
    if (data.partnerId !== undefined) { updates.push('partner_id = ?'); values.push(data.partnerId ?? null); }
    if (data.linkedAccountId !== undefined) { updates.push('linked_account_id = ?'); values.push(data.linkedAccountId ?? null); }
    if (data.isActive !== undefined) { updates.push('is_active = ?'); values.push(data.isActive ? 1 : 0); }
    
    updates.push('updated_at = ?');
    values.push(now());
    values.push(id);
    
    this.getDb().run(`UPDATE account SET ${updates.join(', ')} WHERE id = ?`, values);
    this.save();
    return (await this.getAccount(id))!;
  }
  
  async deleteAccount(id: string): Promise<void> {
    this.getDb().run('DELETE FROM account WHERE id = ?', [id]);
    this.save();
  }

  // Move an account + its subtree to a new group / parent (single-path invariant). sql.js runs with FK
  // enforcement off, so a plain sequence of updates is fine here.
  async moveAccountSubtree(rootId: string, newGroupId: string, newParentId: string | null): Promise<void> {
    const root = await this.getAccount(rootId);
    if (!root) return;
    const all = await this.getAccounts(root.entityId);
    const kids = new Map<string, string[]>();
    for (const a of all) if (a.parentId) (kids.get(a.parentId) ?? kids.set(a.parentId, []).get(a.parentId)!).push(a.id);
    const subtree: string[] = [];
    const stack = [rootId];
    while (stack.length) { const x = stack.pop()!; subtree.push(x); for (const c of kids.get(x) ?? []) stack.push(c); }
    const ts = now();
    this.getDb().run('UPDATE account SET account_group_id = ?, parent_id = ?, updated_at = ? WHERE id = ?', [newGroupId, newParentId, ts, rootId]);
    for (const id of subtree) {
      if (id === rootId) continue;
      this.getDb().run('UPDATE account SET account_group_id = ?, updated_at = ? WHERE id = ?', [newGroupId, ts, id]);
    }
    this.save();
  }
  
  private rowToAccount(row: unknown[]): Account {
    return {
      id: row[0] as string,
      entityId: row[1] as string,
      accountGroupId: row[2] as string,
      parentId: row[3] as string | undefined,
      code: row[4] as string | undefined,
      name: row[5] as string,
      description: row[6] as string | undefined,
      unit: row[7] as string,
      costingMethod: row[8] as Account['costingMethod'],
      closedDate: row[9] as string | undefined,
      partnerId: row[10] as string | undefined,
      linkedAccountId: row[11] as string | undefined,
      isActive: Boolean(row[12]),
      createdAt: row[13] as string,
      updatedAt: row[14] as string,
      sourceId: row[15] as string | undefined,
    };
  }
  
  // ===========================================================================
  // Transactions
  // ===========================================================================
  
  async getTransactions(entityId: string, options?: {
    accountId?: string;
    startDate?: string;
    endDate?: string;
    limit?: number;
  }): Promise<Transaction[]> {
    let sql = `
      SELECT DISTINCT t.id, t.entity_id, t.date, t.memo, t.reference, t.created_at, t.updated_at, t.source_id, t.value_unit
      FROM txn t
    `;
    const params: (string | number)[] = [];
    const conditions: string[] = ['t.entity_id = ?'];
    params.push(entityId);
    
    if (options?.accountId) {
      sql += ' JOIN entry e ON e.txn_id = t.id';
      conditions.push('e.account_id = ?');
      params.push(options.accountId);
    }
    
    if (options?.startDate) {
      conditions.push('t.date >= ?');
      params.push(options.startDate);
    }
    
    if (options?.endDate) {
      conditions.push('t.date <= ?');
      params.push(options.endDate);
    }
    
    sql += ` WHERE ${conditions.join(' AND ')} ORDER BY t.date DESC, t.created_at DESC`;
    
    if (options?.limit) {
      sql += ` LIMIT ?`;
      params.push(options.limit);
    }
    
    const rows = this.getDb().exec(sql, params);
    if (!rows.length) return [];
    return rows[0].values.map(this.rowToTransaction);
  }
  
  async getTransaction(id: string): Promise<Transaction | null> {
    const rows = this.getDb().exec(`
      SELECT id, entity_id, date, memo, reference, created_at, updated_at, source_id, value_unit
      FROM txn WHERE id = ?
    `, [id]);
    if (!rows.length || !rows[0].values.length) return null;
    return this.rowToTransaction(rows[0].values[0]);
  }
  
  async createTransaction(data: TransactionInput, entries: EntryInput[]): Promise<Transaction> {
    const id = uuid();
    const ts = now();
    
    // Validate entries balance IN THE RECKONING UNIT (see domain/units.md).
    assertBalanced(entries, data.valueUnit);
    
    this.getDb().run(`
      INSERT INTO txn (id, entity_id, date, memo, reference, value_unit, source_id, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    `, [id, data.entityId, data.date, data.memo ?? null, data.reference ?? null, data.valueUnit ?? null,
        data.sourceId ?? null, ts, ts]);
    
    // Insert entries
    for (const entry of entries) {
      const entryId = uuid();
      this.getDb().run(`
        INSERT INTO entry (id, txn_id, account_id, amount, value, note, tag_id, reconciliation_id)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?)
      `, [entryId, id, entry.accountId, entry.amount, entry.value ?? null, entry.note ?? null,
          entry.tagId ?? null, entry.reconciliationId ?? null]);
    }
    
    this.save();
    return (await this.getTransaction(id))!;
  }
  
  async updateTransaction(id: string, data: Partial<TransactionInput>, entries?: EntryInput[]): Promise<Transaction> {
    if (entries) {
      const valueUnit = 'valueUnit' in data ? data.valueUnit : (await this.getTransaction(id))?.valueUnit;
      assertBalanced(entries, valueUnit);
    }
    const updates: string[] = [];
    const values: (string | null)[] = [];

    if (data.date !== undefined) { updates.push('date = ?'); values.push(data.date); }
    if (data.memo !== undefined) { updates.push('memo = ?'); values.push(data.memo ?? null); }
    if (data.reference !== undefined) { updates.push('reference = ?'); values.push(data.reference ?? null); }
    if (data.valueUnit !== undefined) { updates.push('value_unit = ?'); values.push(data.valueUnit ?? null); }

    updates.push('updated_at = ?');
    values.push(now());

    const db = this.getDb();
    db.run('BEGIN');
    try {
      db.run(`UPDATE txn SET ${updates.join(', ')} WHERE id = ?`, [...values, id]);
      if (entries) {
        // Replace the transaction's entries wholesale (simplest correct edit).
        db.run('DELETE FROM entry WHERE txn_id = ?', [id]);
        for (const e of entries) {
          db.run('INSERT INTO entry (id, txn_id, account_id, amount, value, note, tag_id, reconciliation_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
            [uuid(), id, e.accountId, e.amount, e.value ?? null, e.note ?? null, e.tagId ?? null, e.reconciliationId ?? null]);
        }
      }
      db.run('COMMIT');
    } catch (err) {
      try { db.run('ROLLBACK'); } catch { /* ignore */ }
      throw err;
    }
    this.save();
    return (await this.getTransaction(id))!;
  }
  
  async deleteTransaction(id: string): Promise<void> {
    this.getDb().run('DELETE FROM txn WHERE id = ?', [id]); // Cascade deletes entries
    this.save();
  }
  
  private rowToTransaction(row: unknown[]): Transaction {
    return {
      id: row[0] as string,
      entityId: row[1] as string,
      date: row[2] as string,
      memo: row[3] as string | undefined,
      reference: row[4] as string | undefined,
      createdAt: row[5] as string,
      updatedAt: row[6] as string,
      sourceId: row[7] as string | undefined,
      valueUnit: (row[8] as string | null) ?? undefined,
    };
  }
  
  // ===========================================================================
  // Reference rates
  //
  // Report-time valuation only. Transaction rates are NOT here — they live on the entries as
  // value/amount, so one transaction can carry a different rate per entry.
  // ===========================================================================

  async getExchangeRates(options?: { unitA?: string; unitB?: string; asOf?: string }): Promise<Exchange[]> {
    const where: string[] = [];
    const params: (string | number)[] = [];
    if (options?.unitA) { where.push('unit_a = ?'); params.push(options.unitA); }
    if (options?.unitB) { where.push('unit_b = ?'); params.push(options.unitB); }
    // Conversions are as-of the report date, never today.
    if (options?.asOf) { where.push('date <= ?'); params.push(options.asOf); }
    const rows = this.getDb().exec(
      `SELECT id, date, unit_a, unit_b, rate_numerator, rate_denominator, source, notes FROM exchange`
      + `${where.length ? ` WHERE ${where.join(' AND ')}` : ''} ORDER BY date DESC`, params);
    if (!rows.length) return [];
    return rows[0].values.map((row) => ({
      id: row[0] as string,
      date: row[1] as string,
      unitA: row[2] as string,
      unitB: row[3] as string,
      rateNumerator: row[4] as number,
      rateDenominator: row[5] as number,
      source: row[6] as Exchange['source'],
      notes: (row[7] as string | null) ?? undefined,
    }));
  }

  async createExchangeRate(data: ExchangeInput): Promise<Exchange> {
    const rate: Exchange = { ...data, id: uuid() };
    this.getDb().run(
      `INSERT INTO exchange (id, date, unit_a, unit_b, rate_numerator, rate_denominator, source, notes)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      [rate.id, rate.date, rate.unitA, rate.unitB, rate.rateNumerator, rate.rateDenominator,
        rate.source, rate.notes ?? null]);
    this.save();
    return rate;
  }

  // ===========================================================================
  // Entries
  // ===========================================================================
  
  async getEntries(transactionId: string): Promise<Entry[]> {
    const rows = this.getDb().exec(`
      SELECT id, txn_id, account_id, amount, note, tag_id, reconciliation_id, value
      FROM entry WHERE txn_id = ?
    `, [transactionId]);
    if (!rows.length) return [];
    return rows[0].values.map(this.rowToEntry);
  }
  
  async getEntriesForEntity(entityId: string): Promise<Entry[]> {
    const rows = this.getDb().exec(`
      SELECT e.id, e.txn_id, e.account_id, e.amount, e.note, e.tag_id, e.reconciliation_id, e.value
      FROM entry e JOIN txn t ON t.id = e.txn_id WHERE t.entity_id = ?
    `, [entityId]);
    if (!rows.length) return [];
    return rows[0].values.map(this.rowToEntry);
  }

  async getEntriesForAccount(accountId: string, options?: {
    startDate?: string;
    endDate?: string;
    unreconciled?: boolean;
  }): Promise<Entry[]> {
    let sql = `
      SELECT e.id, e.txn_id, e.account_id, e.amount, e.note, e.tag_id, e.reconciliation_id, e.value
      FROM entry e
      JOIN txn t ON t.id = e.txn_id
      WHERE e.account_id = ?
    `;
    const params: (string | number)[] = [accountId];
    
    if (options?.startDate) {
      sql += ' AND t.date >= ?';
      params.push(options.startDate);
    }
    
    if (options?.endDate) {
      sql += ' AND t.date <= ?';
      params.push(options.endDate);
    }
    
    if (options?.unreconciled) {
      sql += ' AND e.reconciliation_id IS NULL';
    }
    
    sql += ' ORDER BY t.date';
    
    const rows = this.getDb().exec(sql, params);
    if (!rows.length) return [];
    return rows[0].values.map(this.rowToEntry);
  }
  
  private rowToEntry(row: unknown[]): Entry {
    return {
      id: row[0] as string,
      transactionId: row[1] as string,
      accountId: row[2] as string,
      amount: row[3] as number,
      note: row[4] as string | undefined,
      tagId: row[5] as string | undefined,
      reconciliationId: row[6] as string | undefined,
      value: (row[7] as number | null) ?? undefined,
    };
  }
  
  // ===========================================================================
  // Units
  // ===========================================================================
  
  async getUnits(): Promise<Unit[]> {
    const rows = this.getDb().exec(`
      SELECT code, name, symbol, unit_type, display_divisor
      FROM unit ORDER BY code
    `);
    if (!rows.length) return [];
    return rows[0].values.map(this.rowToUnit);
  }
  
  async getUnit(code: string): Promise<Unit | null> {
    const rows = this.getDb().exec(`
      SELECT code, name, symbol, unit_type, display_divisor
      FROM unit WHERE code = ?
    `, [code]);
    if (!rows.length || !rows[0].values.length) return null;
    return this.rowToUnit(rows[0].values[0]);
  }
  
  async createUnit(data: UnitInput): Promise<Unit> {
    this.getDb().run(`
      INSERT INTO unit (code, name, symbol, unit_type, display_divisor)
      VALUES (?, ?, ?, ?, ?)
    `, [data.code, data.name, data.symbol ?? null, data.unitType, data.displayDivisor]);
    this.save();
    return (await this.getUnit(data.code))!;
  }
  
  async updateUnit(code: string, data: Partial<UnitInput>): Promise<Unit> {
    const updates: string[] = [];
    const values: (string | number | null)[] = [];
    
    if (data.name !== undefined) { updates.push('name = ?'); values.push(data.name); }
    if (data.symbol !== undefined) { updates.push('symbol = ?'); values.push(data.symbol ?? null); }
    if (data.unitType !== undefined) { updates.push('unit_type = ?'); values.push(data.unitType); }
    if (data.displayDivisor !== undefined) { updates.push('display_divisor = ?'); values.push(data.displayDivisor); }
    
    values.push(code);
    this.getDb().run(`UPDATE unit SET ${updates.join(', ')} WHERE code = ?`, values);
    this.save();
    return (await this.getUnit(code))!;
  }
  
  private rowToUnit(row: unknown[]): Unit {
    return {
      code: row[0] as string,
      name: row[1] as string,
      symbol: row[2] as string | undefined,
      unitType: row[3] as Unit['unitType'],
      displayDivisor: row[4] as number,
    };
  }
  
  // ===========================================================================
  // Balance Calculations
  // ===========================================================================
  
  async getAccountBalance(accountId: string, asOf?: string): Promise<number> {
    // The txn join exists only to date-filter; skip it when unbounded (also matches the production
    // backend, where the store-side JOIN is pathologically slow — see production/service.ts).
    const sql = asOf
      ? 'SELECT COALESCE(SUM(e.amount), 0) as balance FROM entry e JOIN txn t ON t.id = e.txn_id WHERE e.account_id = ? AND t.date <= ?'
      : 'SELECT COALESCE(SUM(amount), 0) as balance FROM entry WHERE account_id = ?';
    const params: string[] = asOf ? [accountId, asOf] : [accountId];

    const rows = this.getDb().exec(sql, params);
    if (!rows.length || !rows[0].values.length) return 0;
    return rows[0].values[0][0] as number;
  }
  
  async getBalanceSheet(
    entityId: string, 
    endDate?: string,
    startDate?: string,
    displayUnit?: string,
    valuation: Valuation = 'COST'
  ): Promise<BalanceSheetData> {
    const end = endDate || new Date().toISOString().split('T')[0];
    
    log.data.info(`getBalanceSheet called: entity=${entityId}, endDate=${end}, startDate=${startDate || 'null'}`);
    
    // Build SQL query with conditional date filtering
    // Strategy: Use CASE in the SUM to conditionally include amounts based on dates
    let sql: string;
    let params: (string | null)[];
    
    if (startDate) {
      // Period-based query: filter I/E accounts to date range
      sql = `
        SELECT 
          a.id as account_id,
          a.name as account_name,
          a.code as account_code,
          g.id as group_id,
          g.name as group_name,
          g.account_type,
          a.unit,
          COALESCE(SUM(
            CASE 
              WHEN g.account_type IN ('ASSET', 'LIABILITY', 'EQUITY') AND t.date <= ? THEN e.amount
              WHEN g.account_type IN ('INCOME', 'EXPENSE') AND t.date >= ? AND t.date <= ? THEN e.amount
              ELSE 0
            END
          ), 0) as balance,
          COALESCE(SUM(
            CASE 
              WHEN g.account_type IN ('ASSET', 'LIABILITY', 'EQUITY') AND t.date <= ? THEN COALESCE(e.value, e.amount)
              WHEN g.account_type IN ('INCOME', 'EXPENSE') AND t.date >= ? AND t.date <= ? THEN COALESCE(e.value, e.amount)
              ELSE 0
            END
          ), 0) as cost
        FROM account a
        JOIN account_group g ON g.id = a.account_group_id
        LEFT JOIN entry e ON e.account_id = a.id
        LEFT JOIN txn t ON t.id = e.txn_id AND t.date <= ?
        WHERE a.entity_id = ? AND a.is_active = 1
        GROUP BY a.id, a.name, a.code, g.id, g.name, g.account_type, a.unit
        ORDER BY g.display_order, a.code
      `;
      params = [end, startDate, end, end, startDate, end, end, entityId];
      log.data.debug(`Using period-based query: ${startDate} to ${end}`);
    } else {
      // Cumulative query: all accounts through endDate
      sql = `
        SELECT 
          a.id as account_id,
          a.name as account_name,
          a.code as account_code,
          g.id as group_id,
          g.name as group_name,
          g.account_type,
          a.unit,
          COALESCE(SUM(CASE WHEN t.date <= ? THEN e.amount ELSE 0 END), 0) as balance,
          COALESCE(SUM(CASE WHEN t.date <= ? THEN COALESCE(e.value, e.amount) ELSE 0 END), 0) as cost
        FROM account a
        JOIN account_group g ON g.id = a.account_group_id
        LEFT JOIN entry e ON e.account_id = a.id
        LEFT JOIN txn t ON t.id = e.txn_id AND t.date <= ?
        WHERE a.entity_id = ? AND a.is_active = 1
        GROUP BY a.id, a.name, a.code, g.id, g.name, g.account_type, a.unit
        ORDER BY g.display_order, a.code
      `;
      params = [end, end, end, entityId];
      log.data.debug(`Using cumulative query through ${end}`);
    }
    
    const rows = this.getDb().exec(sql, params);
    
    // Collect native balances (each in its account's OWN unit), then value them in the display unit.
    // Single-unit books take an identity pass through valueReport — no estimates, no gain/loss line.
    const nativeBalances: NativeAccountBalance[] = [];
    if (rows.length && rows[0].values.length) {
      for (const row of rows[0].values) {
        nativeBalances.push({
          accountId: row[0] as string,
          accountName: row[1] as string,
          accountCode: row[2] as string | undefined,
          groupId: row[3] as string,
          groupName: row[4] as string,
          accountType: row[5] as AccountType,
          unit: row[6] as string,
          balance: row[7] as number,
          nativeBalance: row[7] as number,
          nativeUnit: row[6] as string,
          cost: row[8] as number,
        } as NativeAccountBalance & { cost: number });
      }
    }

    const entity = await this.getEntity(entityId);
    const display = displayUnit ?? entity?.baseUnit ?? 'USD';

    // COST reports what was paid (already in the reckoning unit); MARKET reports the quantity for
    // valueReport to convert. Mirrors production/service.ts.
    const ru = this.getDb().exec(
      'SELECT DISTINCT value_unit FROM txn WHERE entity_id = ? AND value_unit IS NOT NULL', [entityId]);
    const reckoningUnits: string[] = ru.length ? ru[0].values.map((r) => r[0] as string) : [];
    const costIsInDisplayUnit = reckoningUnits.every((u) => u === display);
    if (valuation === 'COST' && costIsInDisplayUnit) {
      for (const b of nativeBalances as Array<NativeAccountBalance & { cost: number }>) {
        if (b.cost !== b.balance) { b.balance = b.cost; b.unit = display; }
      }
    }

    const needsRates = nativeBalances.some((b) => b.unit !== display);
    const units = needsRates ? await this.getUnits() : [];
    const rates = needsRates ? await this.getExchangeRates({ asOf: end }) : [];
    const valued = valueReport(nativeBalances, display, rates, units, end);
    const { accountBalances, groupBalances } = valued;
    const { assets: totalAssets, liabilities: totalLiabilities, equity: totalEquity,
      income: totalIncome, expense: totalExpense } = valued.totals;

    // Calculate net income (Income - Expense)
    // Income is credit (negative), Expense is debit (positive)
    // Net Income = -totalIncome - totalExpense
    const netIncome = -totalIncome - totalExpense;
    
    // Net worth = Assets - Liabilities
    // (Liabilities are negative in our system, so we add them)
    const netWorth = totalAssets + totalLiabilities;
    
    // For display purposes:
    // - totalEquity returns ONLY equity accounts (not including net income)
    // - Frontend will add Retained Earnings (net income) when displaying Balance Sheet
    // - Liabilities and Equity are displayed as positive (absolute value)
    
    return {
      entityId,
      endDate: end,
      startDate: startDate || undefined,
      displayUnit: display,
      valuation,
      isExact: valuation === 'COST' && costIsInDisplayUnit
        && valued.accountBalances.every((a) => !a.isEstimate) && !valued.totalsArePartial,
      unrecognizedGainLoss: valued.unrecognizedGainLoss,
      unvaluedUnits: valued.unvaluedUnits,
      totalsArePartial: valued.totalsArePartial,
      netWorth,
      totalAssets,
      // Present credit-normal totals by NEGATING the signed sum (not Math.abs) so a net-debit
      // equity/liability or a net loss keeps the Assets = Liabilities + Equity + Net Income identity
      // exact. See production/service.ts for the full note.
      totalLiabilities: -totalLiabilities,
      totalEquity: -totalEquity,            // Only equity accounts, no net income
      totalIncome: -totalIncome,            // Add for frontend use
      totalExpense,                         // Add for frontend use
      groupBalances,
      accountBalances,
    };
  }
  
  // ===========================================================================
  // Ledger View
  // ===========================================================================
  
  async getLedgerEntries(accountId: string, options?: {
    startDate?: string;
    endDate?: string;
    limit?: number;
    sortOrder?: 'oldest' | 'newest';
  }): Promise<LedgerEntry[]> {
    // Get all entries for this account with transaction data
    let sql = `
      SELECT 
        e.id as entry_id,
        t.id as txn_id,
        t.date,
        t.reference,
        t.memo,
        e.amount,
        e.note,
        (SELECT COUNT(*) FROM entry WHERE txn_id = t.id) as entry_count
      FROM entry e
      JOIN txn t ON t.id = e.txn_id
      WHERE e.account_id = ?
    `;
    const params: (string | number)[] = [accountId];
    
    if (options?.startDate) {
      sql += ' AND t.date >= ?';
      params.push(options.startDate);
    }
    if (options?.endDate) {
      sql += ' AND t.date <= ?';
      params.push(options.endDate);
    }
    
    // Apply sort order (default: oldest first)
    const sortOrder = options?.sortOrder || 'oldest';
    if (sortOrder === 'newest') {
      sql += ' ORDER BY t.date DESC, t.created_at DESC';
    } else {
      sql += ' ORDER BY t.date ASC, t.created_at ASC';
    }
    
    if (options?.limit) {
      sql += ' LIMIT ?';
      params.push(options.limit);
    }
    
    const rows = this.getDb().exec(sql, params);
    if (!rows.length) return [];
    
    const entries: LedgerEntry[] = [];
    let runningBalance = 0;
    
    for (const row of rows[0].values) {
      const entryId = row[0] as string;
      const txnId = row[1] as string;
      const amount = row[5] as number;
      const entryCount = row[7] as number;
      const isSplit = entryCount > 2;
      
      runningBalance += amount;
      
      // Get offset account (for simple transactions)
      let offsetAccountId: string | undefined;
      let offsetAccountName: string | undefined;
      let offsetAccountPath: string | undefined;
      let splitEntries: SplitEntry[] | undefined;
      
      if (isSplit) {
        // Get all other entries for splits
        const splitRows = this.getDb().exec(`
          SELECT e.id, e.account_id, a.name, e.amount, e.note
          FROM entry e
          JOIN account a ON a.id = e.account_id
          WHERE e.txn_id = ? AND e.id != ?
          ORDER BY e.amount DESC
        `, [txnId, entryId]);
        
        if (splitRows.length && splitRows[0].values.length) {
          splitEntries = splitRows[0].values.map(r => ({
            entryId: r[0] as string,
            accountId: r[1] as string,
            accountName: r[2] as string,
            accountPath: r[2] as string, // TODO: Build full path
            amount: r[3] as number,
            note: r[4] as string | undefined,
          }));
        }
      } else {
        // Get the single offset account
        const offsetRows = this.getDb().exec(`
          SELECT e.account_id, a.name, g.name as group_name, g.account_type
          FROM entry e
          JOIN account a ON a.id = e.account_id
          JOIN account_group g ON g.id = a.account_group_id
          WHERE e.txn_id = ? AND e.id != ?
          LIMIT 1
        `, [txnId, entryId]);
        
        if (offsetRows.length && offsetRows[0].values.length) {
          offsetAccountId = offsetRows[0].values[0][0] as string;
          offsetAccountName = offsetRows[0].values[0][1] as string;
          const offsetGroupName = offsetRows[0].values[0][2] as string;
          const offsetAccountType = offsetRows[0].values[0][3] as string;
          const offsetTypeName = {
            'ASSET': 'Assets',
            'LIABILITY': 'Liabilities',
            'EQUITY': 'Equity',
            'INCOME': 'Income',
            'EXPENSE': 'Expenses',
          }[offsetAccountType] || offsetAccountType;
          offsetAccountPath = `${offsetTypeName} : ${offsetGroupName} : ${offsetAccountName}`;
        }
      }
      
      entries.push({
        entryId,
        transactionId: txnId,
        date: row[2] as string,
        reference: row[3] as string | undefined,
        memo: row[4] as string | undefined,
        accountId,
        amount,
        note: row[6] as string | undefined,
        runningBalance,
        offsetAccountId,
        offsetAccountName,
        offsetAccountPath,
        isSplit,
        splitEntries,
      });
    }
    
    return entries;
  }
  
  async searchAccounts(entityId: string, query: string): Promise<Array<{
    id: string;
    name: string;
    path: string;
    code?: string;
  }>> {
    const lowerQuery = query.toLowerCase();
    
    // Get all accounts for this entity with group info
    const rows = this.getDb().exec(`
      SELECT a.id, a.name, a.code, g.name as group_name, g.account_type
      FROM account a
      JOIN account_group g ON g.id = a.account_group_id
      WHERE a.entity_id = ? AND a.is_active = 1
      ORDER BY g.display_order, a.code, a.name
    `, [entityId]);
    
    if (!rows.length) return [];
    
    const results: Array<{
      id: string;
      name: string;
      path: string;
      code?: string;
    }> = [];
    
    for (const row of rows[0].values) {
      const id = row[0] as string;
      const name = row[1] as string;
      const code = row[2] as string | undefined;
      const groupName = row[3] as string;
      const accountType = row[4] as string;
      
      // Build path: Type : Group : Account
      const typeName = {
        'ASSET': 'Assets',
        'LIABILITY': 'Liabilities',
        'EQUITY': 'Equity',
        'INCOME': 'Income',
        'EXPENSE': 'Expenses',
      }[accountType] || accountType;
      
      const path = `${typeName} : ${groupName} : ${name}`;
      
      // Check if query matches any part
      if (
        name.toLowerCase().includes(lowerQuery) ||
        groupName.toLowerCase().includes(lowerQuery) ||
        path.toLowerCase().includes(lowerQuery) ||
        (code && code.toLowerCase().includes(lowerQuery))
      ) {
        results.push({ id, name, path, code });
      }
    }
    
    // Sort by relevance: prioritize matches at start of path/name/type
    results.sort((a, b) => {
      const aPath = a.path.toLowerCase();
      const bPath = b.path.toLowerCase();
      const aName = a.name.toLowerCase();
      const bName = b.name.toLowerCase();
      
      // 1. Exact match on account name
      if (aName === lowerQuery) return -1;
      if (bName === lowerQuery) return 1;
      
      // 2. Path starts with query (e.g., "L" matches "Liabilities" before "Assets : Land")
      const aPathStarts = aPath.startsWith(lowerQuery);
      const bPathStarts = bPath.startsWith(lowerQuery);
      if (aPathStarts && !bPathStarts) return -1;
      if (!aPathStarts && bPathStarts) return 1;
      
      // 3. Name starts with query
      const aNameStarts = aName.startsWith(lowerQuery);
      const bNameStarts = bName.startsWith(lowerQuery);
      if (aNameStarts && !bNameStarts) return -1;
      if (!aNameStarts && bNameStarts) return 1;
      
      // 4. Type name starts with query (extract first element before " : ")
      const aType = aPath.split(' : ')[0];
      const bType = bPath.split(' : ')[0];
      const aTypeStarts = aType.startsWith(lowerQuery);
      const bTypeStarts = bType.startsWith(lowerQuery);
      if (aTypeStarts && !bTypeStarts) return -1;
      if (!aTypeStarts && bTypeStarts) return 1;
      
      // 5. Fall back to original order (display_order)
      return 0;
    });
    
    return results;
  }
  
  // ===========================================================================
  // Transaction Search (Cross-entity)
  // ===========================================================================
  
  async getAllTransactions(): Promise<LedgerEntry[]> {
    log.data.info('Getting all transactions across all entities');
    
    // Get all entries with transaction, account, entity, and group data
    const sql = `
      SELECT 
        e.id as entry_id,
        t.id as txn_id,
        t.date,
        t.reference,
        t.memo,
        e.account_id,
        e.amount,
        e.note,
        a.name as account_name,
        a.entity_id,
        en.name as entity_name,
        g.name as group_name,
        g.account_type,
        (SELECT COUNT(*) FROM entry WHERE txn_id = t.id) as entry_count
      FROM entry e
      JOIN txn t ON t.id = e.txn_id
      JOIN account a ON a.id = e.account_id
      JOIN entity en ON en.id = a.entity_id
      JOIN account_group g ON g.id = a.account_group_id
      ORDER BY t.date DESC, t.created_at DESC, e.id ASC
    `;
    
    const rows = this.getDb().exec(sql);
    if (!rows.length) {
      log.data.info('No transactions found');
      return [];
    }
    
    const entries: LedgerEntry[] = [];
    const processedTxns = new Set<string>();
    
    for (const row of rows[0].values) {
      const entryId = row[0] as string;
      const txnId = row[1] as string;
      const amount = row[6] as number;
      const accountId = row[5] as string;
      const accountName = row[8] as string;
      const entityId = row[9] as string;
      const entityName = row[10] as string;
      const groupName = row[11] as string;
      const accountType = row[12] as string;
      const entryCount = row[13] as number;
      const isSplit = entryCount > 2;
      
      // Build full account path
      const typeName = {
        'ASSET': 'Assets',
        'LIABILITY': 'Liabilities',
        'EQUITY': 'Equity',
        'INCOME': 'Income',
        'EXPENSE': 'Expenses',
      }[accountType] || accountType;
      const accountPath = `${typeName} : ${groupName} : ${accountName}`;
      
      // Get offset account or splits (only once per transaction)
      let offsetAccountId: string | undefined;
      let offsetAccountName: string | undefined;
      let offsetAccountPath: string | undefined;
      let splitEntries: SplitEntry[] | undefined;
      
      if (!processedTxns.has(txnId)) {
        processedTxns.add(txnId);
        
        if (isSplit) {
          // Get all other entries for splits
          const splitRows = this.getDb().exec(`
            SELECT e.id, e.account_id, a.name, g.name as group_name, g.account_type, e.amount, e.note
            FROM entry e
            JOIN account a ON a.id = e.account_id
            JOIN account_group g ON g.id = a.account_group_id
            WHERE e.txn_id = ? AND e.id != ?
            ORDER BY e.amount DESC
          `, [txnId, entryId]);
          
          if (splitRows.length && splitRows[0].values.length) {
            splitEntries = splitRows[0].values.map(r => {
              const splitAccountType = r[4] as string;
              const splitTypeName = {
                'ASSET': 'Assets',
                'LIABILITY': 'Liabilities',
                'EQUITY': 'Equity',
                'INCOME': 'Income',
                'EXPENSE': 'Expenses',
              }[splitAccountType] || splitAccountType;
              const splitPath = `${splitTypeName} : ${r[3] as string} : ${r[2] as string}`;
              
              return {
                entryId: r[0] as string,
                accountId: r[1] as string,
                accountName: r[2] as string,
                accountPath: splitPath,
                amount: r[5] as number,
                note: r[6] as string | undefined,
              };
            });
          }
        } else {
          // Get the single offset account
          const offsetRows = this.getDb().exec(`
            SELECT e.account_id, a.name, g.name as group_name, g.account_type
            FROM entry e
            JOIN account a ON a.id = e.account_id
            JOIN account_group g ON g.id = a.account_group_id
            WHERE e.txn_id = ? AND e.id != ?
            LIMIT 1
          `, [txnId, entryId]);
          
          if (offsetRows.length && offsetRows[0].values.length) {
            offsetAccountId = offsetRows[0].values[0][0] as string;
            const offsetName = offsetRows[0].values[0][1] as string;
            const offsetGroupName = offsetRows[0].values[0][2] as string;
            const offsetAccountType = offsetRows[0].values[0][3] as string;
            const offsetTypeName = {
              'ASSET': 'Assets',
              'LIABILITY': 'Liabilities',
              'EQUITY': 'Equity',
              'INCOME': 'Income',
              'EXPENSE': 'Expenses',
            }[offsetAccountType] || offsetAccountType;
            offsetAccountName = offsetName;  // Just the account name
            offsetAccountPath = `${offsetTypeName} : ${offsetGroupName} : ${offsetName}`;  // Full path
          }
        }
      }
      
      entries.push({
        entryId,
        transactionId: txnId,
        date: row[2] as string,
        reference: row[3] as string | undefined,
        memo: row[4] as string | undefined,
        accountId,
        amount,
        note: row[7] as string | undefined,
        runningBalance: 0, // Not applicable in cross-account view
        offsetAccountId,
        offsetAccountName,
        offsetAccountPath,
        isSplit,
        splitEntries,
        // Additional fields for search view (stored in memo/reference for now)
        // We'll use a type assertion to add these
      } as LedgerEntry & { entityId?: string; entityName?: string; accountName?: string; accountPath?: string });
      
      // Add entity and account info to the entry object
      (entries[entries.length - 1] as any).entityId = entityId;
      (entries[entries.length - 1] as any).entityName = entityName;
      (entries[entries.length - 1] as any).accountName = accountName;
      (entries[entries.length - 1] as any).accountPath = accountPath;
    }
    
    log.data.info(`Found ${entries.length} entries across all entities`);
    return entries;
  }

  // ===========================================================================
  // Bulk import (atomic) — one transaction, single save
  // ===========================================================================

  async bulkImport(data: BulkImportData): Promise<void> {
    const db = this.getDb();
    db.run('BEGIN');
    try {
      for (const u of data.units ?? []) {
        db.run(
          'INSERT INTO unit (code, name, symbol, unit_type, display_divisor) VALUES (?, ?, ?, ?, ?)',
          [u.code, u.name, u.symbol ?? null, u.unitType, u.displayDivisor]);
      }
      for (const a of data.accounts) {
        db.run(
          `INSERT INTO account (id, entity_id, account_group_id, parent_id, code, name, description,
            unit, costing_method, closed_date, partner_id, linked_account_id, is_active, source_id, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          [a.id, a.entityId, a.accountGroupId, a.parentId ?? null, a.code ?? null, a.name,
            a.description ?? null, a.unit, a.costingMethod ?? null, a.closedDate ?? null,
            a.partnerId ?? null, a.linkedAccountId ?? null, a.isActive ? 1 : 0, a.sourceId ?? null,
            a.createdAt, a.updatedAt]);
      }
      for (const t of data.transactions) {
        db.run(
          'INSERT INTO txn (id, entity_id, date, memo, reference, value_unit, source_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
          [t.id, t.entityId, t.date, t.memo ?? null, t.reference ?? null, t.valueUnit ?? null,
            t.sourceId ?? null, t.createdAt, t.updatedAt]);
      }
      for (const e of data.entries) {
        db.run(
          'INSERT INTO entry (id, txn_id, account_id, amount, value, note, tag_id, reconciliation_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
          [e.id, e.transactionId, e.accountId, e.amount, e.value ?? null, e.note ?? null,
            e.tagId ?? null, e.reconciliationId ?? null]);
      }
      for (const r of data.rates ?? []) {
        db.run(
          'INSERT INTO exchange (id, date, unit_a, unit_b, rate_numerator, rate_denominator, source, notes) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
          [r.id, r.date, r.unitA, r.unitB, r.rateNumerator, r.rateDenominator, r.source, r.notes ?? null]);
      }
      db.run('COMMIT');
    } catch (err) {
      try { db.run('ROLLBACK'); } catch { /* ignore */ }
      throw err;
    }
    this.save();
  }
}

// Export singleton
export const sqliteService = new SqliteDataService();

