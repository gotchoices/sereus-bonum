// The web host's data service: the core engine (@bonum/core/engine) on the browser's stores.
// See docs/app-family.md § The host and design/specs/web/global/data-backend.md.
//   quereus-local → a local store: Quereus over IndexedDB (@quereus/plugin-indexeddb), database "bonum".
//   quereus-p2p   → a strand store: this browser's device of the user's cadre (./cadre.ts), founded or joined.
import { createDataService, type LocalStore, type StrandStore, type StorePlugin } from '@bonum/core/engine';
import { USE_OPTIMYSTIC, DEBUG_DATA } from '$lib/config';

const localStore: LocalStore = {
  kind: 'local',
  plugin: async () => (await import('@quereus/plugin-indexeddb/plugin')).default as unknown as StorePlugin,
  config: { databaseName: 'bonum' },
};

const strandStore: StrandStore = {
  kind: 'strand',
  // Seeds only in the session that founded the books (Settings → Sereus); a browser that joined never does.
  get founder() { return cadre?.foundedThisSession ?? false; },
  open: async () => {
    const { webCadreService } = await import('./cadre');
    cadre = webCadreService;
    return webCadreService.openBooks();
  },
  close: async () => (await import('./cadre')).webCadreService.stop(),
};
let cadre: { foundedThisSession: boolean } | undefined;

export const quereusService = createDataService({
  store: USE_OPTIMYSTIC ? strandStore : localStore,
  // New books get the two demo entities, as before; demo transactions only with VITE_DEBUG_DATA.
  seed: { demoEntities: true, demoTransactions: DEBUG_DATA },
});
