// The CLI's host: the core engine on a LevelDB store in the profile folder, and the import service with the
// source modules this CLI ships (GnuCash, parsed with @xmldom/xmldom). See docs/app-family.md § The host.
import { DOMParser } from '@xmldom/xmldom';
import { createDataService, type QuereusDataService, type StorePlugin } from '@bonum/core/engine';
import { ImportService } from '@bonum/core/import';
import { gnucashSource, type XmlElement } from '@bonum/core/import/gnucash';
import { configureLog } from '@bonum/core/log';
import { CliError, EXIT } from './errors.js';
import type { Profile } from './profile.js';

export interface Books {
  data: QuereusDataService;
  imports: ImportService;
  close(): Promise<void>;
}

/** Engine log lines go to stderr (stdout is data only); quiet unless --verbose. */
export function configureLogging(verbose: boolean): void {
  configureLog({
    level: verbose ? 'info' : 'warn',
    sink: (level, tag, args) => {
      const text = args.map((a) => (a instanceof Error ? a.message : typeof a === 'string' ? a : JSON.stringify(a))).join(' ');
      process.stderr.write(`${level === 'error' ? 'error' : level === 'warn' ? 'warning' : tag.toLowerCase()}: ${text}\n`);
    },
  });
}

const parseXml = (text: string): XmlElement => {
  let failure: string | undefined;
  const doc = new DOMParser({ onError: (level, message) => { if (level === 'fatalError') failure ??= message; } })
    .parseFromString(text, 'text/xml');
  if (failure || !doc.documentElement) throw new Error(`Invalid XML: ${failure ?? 'no document element'}`);
  return doc.documentElement as unknown as XmlElement;
};

export const sources = [gnucashSource({ parseXml })];

/** Open the profile's books. Throws CliError(5) if another process holds them. */
export async function openBooks(profile: Profile): Promise<Books> {
  const kind = profile.read().store;
  if (kind !== 'local') throw new CliError(EXIT.error, 'strand profiles arrive with phase J5');
  const data = createDataService({
    store: {
      kind: 'local',
      plugin: async () => (await import('@quereus/plugin-leveldb/plugin')).default as unknown as StorePlugin,
      config: { basePath: profile.dataDir },
    },
  });
  const release = profile.lock();
  try {
    await data.initialize();
  } catch (e) {
    release();
    // Belt and braces: the profile lock should have stopped a second process before the store did.
    if (isLocked(e)) throw new CliError(EXIT.unavailable, `profile "${profile.name}" is in use by another process`);
    throw e;
  }
  const imports = new ImportService({ data: async () => data, sources });
  return { data, imports, close: async () => { try { await data.close(); } finally { release(); } } };
}

function isLocked(e: unknown): boolean {
  for (let cur: unknown = e; cur; cur = (cur as { cause?: unknown }).cause) {
    const err = cur as { code?: string; message?: string };
    if (err.code === 'LEVEL_LOCKED' || /lock/i.test(err.message ?? '')) return true;
  }
  return false;
}
