// Import: the generic merge engine and the GnuCash source module live in @bonum/core
// (docs/app-family.md). This is the web host's wiring: the browser's native XML parser and the data service.
import { ImportService } from '@bonum/core/import';
import { gnucashSource, type ParseXml } from '@bonum/core/import/gnucash';
import { getDataService } from '$lib/data';

export * from '@bonum/core/import';
export { unitCodeFor, rationalToSmallestUnit, parseGnuCashXML } from '@bonum/core/import/gnucash';

/** The browser's DOMParser, which reports malformed XML as a <parsererror> document instead of throwing. */
export const browserParseXml: ParseXml = (text) => {
  const doc = new DOMParser().parseFromString(text, 'text/xml');
  const error = doc.getElementsByTagName('parsererror')[0];
  if (error) throw new Error('Invalid XML: ' + error.textContent);
  return doc.documentElement;
};

class WebImportService extends ImportService {
  /** Parse a file the user picked. */
  async parseFile(file: File) {
    return this.parse(file.name, new Uint8Array(await file.arrayBuffer()));
  }
}

export const importService = new WebImportService({
  data: getDataService,
  sources: [gnucashSource({ parseXml: browserParseXml })],
});
