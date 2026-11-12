// Opening books in a local Quereus store (the host names the store plugin: IndexedDB in the browser,
// LevelDB in Node). The live schema is always exactly the DDL: a version mismatch rebuilds the store.

import type { Database } from '@quereus/quereus';
import { SCHEMA_QSQL, SCHEMA_VERSION, splitStatements } from '../protocol/index.js';
import { log } from '../log/index.js';
import { all, get, ensureBalanceMV, ensureMonthlyMV } from './sql.js';
import { seedBooks } from './seed.js';
import type { LocalStore, SeedOptions } from './host.js';

export async function openLocalBooks(store: LocalStore, seed: SeedOptions = {}): Promise<Database> {
  log.data.info('[Quereus] Opening local books...');
  const _t0 = performance.now();
  const _ms = () => Math.round(performance.now() - _t0);
  const { Database: DatabaseCtor } = await import('@quereus/quereus');
  const plugin = await store.plugin();

  const database: Database = new DatabaseCtor();
  // Register the store vtab module directly (rather than registerPlugin, which returns nothing) so we can
  // capture the module handle and rehydrate the persisted catalog below.
  const registrations = await plugin(database, { ...store.config, moduleName: 'store' });
  const storeVtab = registrations.vtables[0];
  (database as unknown as { registerModule: (n: string, m: unknown, a?: unknown) => void })
    .registerModule(storeVtab.name, storeVtab.module, storeVtab.auxData);
  // Tables bind to the registered store module.
  await database.exec("pragma default_vtab_module = 'store'");
  log.data.info(`[Quereus] store opened + registered (${_ms()}ms)`);

  // Rehydrate the persisted schema from the store's __catalog__ (tables + indexes ADOPTED, not rebuilt) —
  // the recommended reopen pattern (quereus docs/store.md § Schema Discovery). Without this we re-ran the
  // full DDL on every open, which rebuilt every secondary index over the persisted rows (~4-5s each →
  // 20-30s at real scale). On a fresh DB the catalog is empty and the DDL is applied once below.
  // rehydrateCatalog lives on the plain StoreModule; the plugin wraps it in an IsolationModule, so it may
  // be on `.underlying`.
  type Rehydratable = { rehydrateCatalog?: (db: Database) => Promise<unknown>; underlying?: Rehydratable };
  const sm = storeVtab.module as Rehydratable;
  const rehydrator: Rehydratable | undefined =
    typeof sm.rehydrateCatalog === 'function' ? sm
      : typeof sm.underlying?.rehydrateCatalog === 'function' ? sm.underlying : undefined;
  try {
    if (rehydrator) { await rehydrator.rehydrateCatalog!(database); log.data.info(`[Quereus] Rehydrated persisted catalog (${_ms()}ms total)`); }
    else log.data.warn('[Quereus] rehydrateCatalog not found on store module — will re-apply schema');
  } catch (e) {
    log.data.warn('[Quereus] rehydrateCatalog failed; falling back to re-applying schema', e);
  }

  const exists = await schemaExists(database);
  const version = exists ? await readSchemaVersion(database) : 0;
  if (exists && version !== SCHEMA_VERSION) {
    // Rebuild from the authoritative schema rather than migrate in place — the live schema is
    // always exactly the DDL. Discards data (export first to keep it); backends aren't kept in sync.
    log.data.warn(`[Quereus] Persisted schema v${version} != current v${SCHEMA_VERSION}; rebuilding (existing data discarded).`);
    await dropAllTables(database);
  }
  if (!exists || version !== SCHEMA_VERSION) {
    log.data.info('[Quereus] Applying schema...');
    for (const stmt of splitStatements(SCHEMA_QSQL)) {
      await database.exec(stmt);
    }
    await stampSchemaVersion(database);
    // New local books are founded right here, so they are seeded right here.
    await seedBooks(database, seed);
    log.data.info('[Quereus] Seeded base units + account groups');
  }

  // Balance materialized views (idempotent; always ensured). getBalanceSheet reads P(D) from these — the
  // current-balance MV for the "as of now" anchor, the monthly MV for historical months. See
  // docs/materialized-balances-design.md and getBalanceSheet's prefix-balance reader.
  await ensureBalanceMV(database);
  try { await ensureMonthlyMV(database); } catch (e) { log.data.warn('[Quereus] ensureMonthlyMV failed', e); }

  log.data.info(`[Quereus] Local books ready (${_ms()}ms)`);
  return database;
}

async function readSchemaVersion(database: Database): Promise<number> {
  try {
    const row = await get<{ version: number }>(database, 'SELECT version FROM schema_meta LIMIT 1');
    return row ? Number(row.version) : 0;
  } catch {
    return 0; // schema_meta absent → treat as pre-versioning
  }
}

async function stampSchemaVersion(database: Database): Promise<void> {
  await database.exec('create table if not exists schema_meta (version integer)');
  await database.exec('DELETE FROM schema_meta');
  await database.exec('INSERT INTO schema_meta (version) VALUES (?)', [SCHEMA_VERSION]);
}

// Dependents before the tables they reference, so FK constraints don't block DELETE/DROP. Any table
// not in this known order is handled first (assumed to be a leaf/dependent).
const DROP_ORDER = [
  'entry', 'exchange', 'reconciliation', 'txn', 'account', 'tag', 'account_group', 'partner', 'entity',
  'unit', 'schema_meta',
];

// Fully clear the persisted store. IMPORTANT: on the IndexedDB store, `DROP TABLE` removes only the
// Quereus schema registration — it does NOT purge the underlying rows, so a re-created table still
// holds its old data (and the re-seed hits a duplicate PK). So DELETE the rows first, then drop.
async function dropAllTables(database: Database): Promise<void> {
  const present = new Set(
    (await all<{ name: string }>(database, "SELECT name FROM schema() WHERE type = 'table'")).map((r) => r.name),
  );
  const order = [...[...present].filter((n) => !DROP_ORDER.includes(n)), ...DROP_ORDER].filter((n) => present.has(n));
  for (const name of order) {
    try { await database.exec(`DELETE FROM ${name}`); }
    catch (e) { log.data.warn(`[Quereus] clear ${name} failed`, e); }
  }
  for (const name of order) {
    try { await database.exec(`DROP TABLE ${name}`); }
    catch (e) { log.data.warn(`[Quereus] drop ${name} failed`, e); }
  }
}

async function schemaExists(database: Database): Promise<boolean> {
  // After rehydrateCatalog() the persisted tables are back in the in-memory catalog, so schema() sees them.
  try {
    const row = await database.get(
      "SELECT name FROM schema() WHERE type = 'table' AND name = 'entity'",
    );
    return row != null;
  } catch {
    return false;
  }
}

