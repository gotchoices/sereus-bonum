// Opening books in a strand. The host built the node and joined (or founded) the strand; StrandDatabase
// has already applied the app schema (protocol/schema.ts appSchemaDDL).

import type { Database } from '@quereus/quereus';
import { log } from '../log/index.js';
import { get } from './sql.js';
import { seedBooks } from './seed.js';
import type { StrandStore, SeedOptions } from './host.js';

export async function openStrandBooks(store: StrandStore, seed: SeedOptions = {}): Promise<Database> {
  log.data.info('[Quereus] Opening strand books...');
  const database = await store.open();
  await database.exec("pragma schema_path = 'app,main'");

  // Only the founder seeds, and only an empty strand. A joining device seeding before its first sync would
  // write a second catalog that forks the strand's.
  if (store.founder) {
    const row = await get<{ c: number }>(database, 'SELECT count(*) as c FROM entity');
    if (!row || Number(row.c) === 0) {
      log.data.info('[Quereus] Seeding the new strand...');
      await seedBooks(database, seed);
    }
  }

  log.data.info('[Quereus] Strand books ready');
  return database;
}
