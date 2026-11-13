// The engine: Bonum's DataService over Quereus, on whichever store the host provides.
import { QuereusDataService } from './service.js';
import type { EngineOptions } from './host.js';

export type { EngineOptions, LocalStore, StrandStore, StorePlugin, StoreRegistrations, SeedOptions } from './host.js';
export { QuereusDataService } from './service.js';
export { getQueryStats, resetQueryStats, all, get, run } from './sql.js';
export * from './demo.js';
export { splitForCommits, STRAND_COMMIT_BYTES } from './batches.js';

/** Create the data service for these books. Call `initialize()` before use. */
export function createDataService(options: EngineOptions): QuereusDataService {
  return new QuereusDataService(options);
}
