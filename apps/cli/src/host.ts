// The CLI's host: the core engine on a LevelDB store in the profile folder, and the import service with the
// source modules this CLI ships (GnuCash, parsed with @xmldom/xmldom). See docs/app-family.md § The host.
import { DOMParser } from '@xmldom/xmldom';
import { createDataService, type QuereusDataService, type StorePlugin } from '@bonum/core/engine';
import { ImportService } from '@bonum/core/import';
import { gnucashSource, type XmlElement } from '@bonum/core/import/gnucash';
import { configureLog } from '@bonum/core/log';
import { CliError, EXIT } from './errors.js';
import type { Profile } from './profile.js';
import { CliNode } from './node.js';
import { randomUUID } from 'node:crypto';

export interface Books {
  data: QuereusDataService;
  imports: ImportService;
  /** Strand profiles: the running cadre node. */
  node?: CliNode;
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

export interface OpenOptions {
  /** Seconds to wait for a strand's node and books (`--wait`). */
  waitSeconds?: number;
  /** `found`: this run founds the books' strand, so it seeds them. */
  found?: { strandName: string };
}

/** Open the profile's books. Throws CliError(5) if another process holds them. */
export async function openBooks(profile: Profile, opts: OpenOptions = {}): Promise<Books> {
  const json = profile.read();
  const release = profile.lock();
  let node: CliNode | undefined;
  try {
    let data: QuereusDataService;
    if (json.store === 'local') {
      data = createDataService({
        store: {
          kind: 'local',
          plugin: async () => (await import('@quereus/plugin-leveldb/plugin')).default as unknown as StorePlugin,
          config: { basePath: profile.dataDir },
        },
      });
    } else {
      if (!json.strandId && !opts.found) throw new CliError(EXIT.error, `profile "${profile.name}" has no books yet (run: bonum found <name>)`);
      node = new CliNode({
        dir: profile.dir, partyId: json.partyId!, relays: json.relays ?? [], listen: json.listen ?? [],
        waitMs: (opts.waitSeconds ?? 30) * 1000,
      });
      const started = node;
      await started.start();
      let strandId = json.strandId;
      if (opts.found) {
        strandId = randomUUID();
        await started.found(strandId);
        // Recorded at once: the strand exists in the cadre from here on, whatever happens next.
        profile.write({ ...json, strandId, strandName: opts.found.strandName });
      }
      const instance = await started.attach(strandId!);
      data = createDataService({
        store: {
          kind: 'strand',
          founder: !!opts.found, // only the run that founds the strand seeds it
          open: async () => instance.database!.getDatabase(),
        },
      });
    }
    await data.initialize();
    const imports = new ImportService({ data: async () => data, sources });
    const stopNode = node;
    return {
      data, imports, node: stopNode,
      close: async () => {
        try {
          await data.close();
          await stopNode?.stop();
        } finally {
          release();
        }
      },
    };
  } catch (e) {
    await node?.stop().catch(() => undefined);
    release();
    // Belt and braces: the profile lock should have stopped a second process before the store did.
    if (isLocked(e)) throw new CliError(EXIT.unavailable, `profile "${profile.name}" is in use by another process`);
    throw e;
  }
}

function isLocked(e: unknown): boolean {
  for (let cur: unknown = e; cur; cur = (cur as { cause?: unknown }).cause) {
    const err = cur as { code?: string; message?: string };
    if (err.code === 'LEVEL_LOCKED' || /lock/i.test(err.message ?? '')) return true;
  }
  return false;
}
