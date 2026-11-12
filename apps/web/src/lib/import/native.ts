// Native books dump/restore lives in @bonum/core (docs/app-family.md); these bind it to the app's data service.
import { exportBooks as coreExportBooks, importNativeBooks as coreImportNativeBooks, type BonumBooksFile } from '@bonum/core/import';
import { getDataService } from '$lib/data';

export type { BonumBooksFile };

/** Dump an entity's full books to a native file object. */
export async function exportBooks(entityId: string): Promise<BonumBooksFile> {
  return coreExportBooks(await getDataService(), entityId);
}

/** Restore a native file into a fresh entity (new ids). Returns the new entity id. */
export async function importNativeBooks(file: BonumBooksFile): Promise<string> {
  return coreImportNativeBooks(await getDataService(), file);
}
