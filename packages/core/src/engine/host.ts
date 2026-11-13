// What an app hands the engine: where its books live (docs/app-family.md § The host).
import type { Database } from '@quereus/quereus';

/**
 * A Quereus store plugin's default export (`@quereus/plugin-indexeddb/plugin`, `@quereus/plugin-leveldb/plugin`):
 * registers nothing itself, returns the store vtab module for the engine to register (IndexedDB's resolves
 * asynchronously, LevelDB's returns at once).
 */
export type StorePlugin = (db: Database, config: Record<string, unknown>) => StoreRegistrations | Promise<StoreRegistrations>;
export interface StoreRegistrations {
  vtables: { name: string; module: unknown; auxData?: unknown }[];
}

/** Books on this device only, in a Quereus store (IndexedDB in the browser, LevelDB in Node). */
export interface LocalStore {
  kind: 'local';
  /** The store plugin, loaded lazily so a strand-only app never bundles it. */
  plugin: () => Promise<StorePlugin>;
  /** The plugin's settings, e.g. `{ databaseName: 'bonum' }` (IndexedDB) or `{ basePath }` (LevelDB). */
  config: Record<string, unknown>;
}

/** Books in a strand of the user's cadre. The app builds and runs the node; the engine uses its database. */
export interface StrandStore {
  kind: 'strand';
  /** Start (or join) the strand and return its Quereus database. */
  open: () => Promise<Database>;
  /** Stop the node. */
  close?: () => Promise<void>;
  /**
   * Whether this device founded the strand. Only a founder seeds the base catalog, and only into an empty
   * strand: a joining device must not write before its first sync.
   */
  founder: boolean;
  /** Budget per commit for bulk writes, as the rows' JSON (default STRAND_COMMIT_BYTES, 1 MiB). */
  maxCommitBytes?: number;
}

/** What gets seeded into new books beyond the base catalog (units + account groups). */
export interface SeedOptions {
  /** The two sample entities with their charts of accounts (web demo; off for the CLI). */
  demoEntities?: boolean;
  /** Sample transactions in the demo entities. */
  demoTransactions?: boolean;
}

export interface EngineOptions {
  store: LocalStore | StrandStore;
  seed?: SeedOptions;
}
