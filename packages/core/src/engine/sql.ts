// SQL helpers over a Quereus Database, query-economy counters, and the balance materialized views.
// Opening a store (local or strand) is in local.ts / strand.ts.

import type { Database, SqlValue } from '@quereus/quereus';

// --- Query helpers --------------------------------------------------------
// eval() yields rows (async iterable); exec() runs statements. Both accept a
// positional params array bound to `?` placeholders.

// Query-economy instrumentation. Cheap integer counters, always maintained; read only via the dev probe
// (window.__bonum). The quereus-local regression suite (test:regression) asserts a DataService op issues a
// size-INDEPENDENT number of queries — a per-row query sneaking back in makes the count scale with rows and
// trips the guard. `rows` is the total materialized across those queries (informational; our full-scan reads
// are O(table) by design). See design/specs/web/global/testing.md (Part C).
const _queryStats = { queries: 0, rows: 0 };
export function getQueryStats(): { queries: number; rows: number } {
  return { queries: _queryStats.queries, rows: _queryStats.rows };
}
export function resetQueryStats(): void {
  _queryStats.queries = 0;
  _queryStats.rows = 0;
}

export async function all<T = Record<string, unknown>>(
  database: Database,
  sql: string,
  params: SqlValue[] = [],
): Promise<T[]> {
  _queryStats.queries++;
  const rows: T[] = [];
  for await (const row of database.eval(sql, params)) rows.push(row as T);
  _queryStats.rows += rows.length;
  return rows;
}

export async function get<T = Record<string, unknown>>(
  database: Database,
  sql: string,
  params: SqlValue[] = [],
): Promise<T | null> {
  _queryStats.queries++;
  for await (const row of database.eval(sql, params)) { _queryStats.rows++; return row as T; }
  return null;
}

export async function run(
  database: Database,
  sql: string,
  params: SqlValue[] = [],
): Promise<void> {
  _queryStats.queries++;
  await database.exec(sql, params);
}

export function uuid(): string {
  return crypto.randomUUID();
}

export function nowIso(): string {
  return new Date().toISOString();
}

// --- Balance materialized view (prototype) -------------------------------------------------------------
// A single-source, incrementally-maintained MV of current per-account balances, persisted to the store
// (IndexedDB). Makes the *current* balance sheet read O(#accounts) instead of scanning every entry — see
// docs/materialized-balances-design.md. Single-source (`SUM … GROUP BY` over `entry`) qualifies for
// Quereus's O(1)-per-write delta-aggregate maintenance. `account_id` uniquely determines its entity, so no
// denormalized `entity_id` is needed; the balance-sheet reader filters to the entity's own accounts.
export const BALANCE_MV = 'account_balance';

export async function ensureBalanceMV(database: Database): Promise<void> {
  await database.exec(
    `CREATE MATERIALIZED VIEW IF NOT EXISTS ${BALANCE_MV} USING store AS
       SELECT account_id, SUM(amount) AS balance, SUM(COALESCE(value, amount)) AS cost
       FROM entry GROUP BY account_id`,
  );
}

export async function dropBalanceMV(database: Database): Promise<void> {
  await database.exec(`DROP MATERIALIZED VIEW IF EXISTS ${BALANCE_MV}`);
}

// --- Monthly balance materialized view -----------------------------------------------------------------
// Per-(entity, account, month) balances. Single-source over `entry` (needs the denormalized entity_id /
// period columns) so it qualifies for incremental delta-aggregate maintenance (O(1)/write). getBalanceSheet
// sums whole months from here for historical dates (`period < D`) + one partial-month base read.
// No secondary index: the read is `entity_id = ? AND period < ?`, served by the primary key's entity_id
// prefix (the group-by key). An (entity_id, period) index measured no faster (5.4) and would cost a write
// per entry. See docs/quereus-workarounds.md W4.
export const MONTHLY_MV = 'account_balance_monthly';

export async function ensureMonthlyMV(database: Database): Promise<void> {
  await database.exec(
    `CREATE MATERIALIZED VIEW IF NOT EXISTS ${MONTHLY_MV} USING store AS
       SELECT entity_id, account_id, period, SUM(amount) AS balance,
              SUM(COALESCE(value, amount)) AS cost
       FROM entry GROUP BY entity_id, account_id, period`,
  );
}

export async function dropMonthlyMV(database: Database): Promise<void> {
  await database.exec(`DROP MATERIALIZED VIEW IF EXISTS ${MONTHLY_MV}`);
}
