// Loading the app's data at start, and again after this browser is set up for Sereus (Settings → Sereus).
import { writable } from 'svelte/store';
import { USE_OPTIMYSTIC } from '$lib/config';
import { initializeEntities } from './entities';
import { loadAccountGroups } from './accounts';

/** Sereus mode on a browser that hasn't founded or joined a cadre yet: there are no books to open. */
export const sereusSetupNeeded = writable(false);

/** Load the books' data, unless Sereus mode has nothing to open yet (then `sereusSetupNeeded` is set). */
export async function initializeAppData(): Promise<'ready' | 'needs-sereus-setup'> {
  if (USE_OPTIMYSTIC) {
    const { webCadreService } = await import('$lib/data/production/cadre');
    if (!(await webCadreService.isSetUp())) {
      sereusSetupNeeded.set(true);
      return 'needs-sereus-setup';
    }
  }
  sereusSetupNeeded.set(false);
  await Promise.all([initializeEntities(), loadAccountGroups()]);
  return 'ready';
}
