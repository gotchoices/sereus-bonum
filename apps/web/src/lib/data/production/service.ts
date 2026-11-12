// The web host's data service: the core engine (@bonum/core/engine) on the browser's stores.
// See docs/app-family.md § The host and design/specs/web/global/data-backend.md.
//   quereus-local → a local store: Quereus over IndexedDB (@quereus/plugin-indexeddb), database "bonum".
//   quereus-p2p   → a strand store: the single-node cadre in ./cadre.ts. This device founds its own strand.
import { createDataService, type LocalStore, type StrandStore, type StorePlugin } from '@bonum/core/engine';
import { USE_OPTIMYSTIC, DEBUG_DATA } from '$lib/config';

const localStore: LocalStore = {
  kind: 'local',
  plugin: async () => (await import('@quereus/plugin-indexeddb/plugin')).default as unknown as StorePlugin,
  config: { databaseName: 'bonum' },
};

const strandStore: StrandStore = {
  kind: 'strand',
  // Single-node for now: the browser is the founder of its own strand (cadre.ts).
  founder: true,
  open: async () => {
    const { webCadreService } = await import('./cadre');
    await webCadreService.ensureStarted();
    return webCadreService.getDatabase();
  },
  close: async () => (await import('./cadre')).webCadreService.stop(),
};

export const quereusService = createDataService({
  store: USE_OPTIMYSTIC ? strandStore : localStore,
  // New books get the two demo entities, as before; demo transactions only with VITE_DEBUG_DATA.
  seed: { demoEntities: true, demoTransactions: DEBUG_DATA },
});
