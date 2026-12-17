// The profile folder: ~/.bonum/<profile>/ (design/specs/cli/commands.md § The profile folder).
import { mkdirSync, readFileSync, writeFileSync, existsSync, chmodSync, openSync, closeSync, unlinkSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve, dirname } from 'node:path';
import { randomUUID } from 'node:crypto';
import { parse as parseYaml } from 'yaml';
import { CliError, EXIT } from './errors.js';

export interface ProfileJson {
  store: 'local' | 'strand';
  createdAt: string;
  /** Strand profiles: this party, its books' strand (once founded or joined), and how the node is reached. */
  partyId?: string;
  strandId?: string;
  strandName?: string;
  relays?: string[];
  listen?: string[];
  /** The one WebSocket port every strand node of this device listens on (`listen --strand-port`); unset, each picks its own. */
  strandPort?: number;
  /** Joined an existing party by device invitation (rather than founding one): never runs owner genesis. */
  joined?: boolean;
}

export interface BookConfig {
  /** Name used on the command line: the entity name unless `name` is given. */
  name: string;
  file: string;
  entity: string;
  source?: string;
  mode: 'mirror' | 'merge';
}

export interface SyncRecord {
  at: string;
  /** SHA-256 of the file as last synced, the mode, and the entity it went into: an identical file is skipped. */
  sha256?: string;
  mode?: BookConfig['mode'];
  entityId?: string;
  created: number;
  updated: number;
  deleted: number;
  existing: number;
  incomplete: number;
  ms: number;
}

/** Device-local state the CLI keeps between runs. */
export interface StateJson {
  paused: string[];
  lastSync: Record<string, SyncRecord>;
}

export class Profile {
  readonly dir: string;
  constructor(home: string, readonly name: string) {
    this.dir = resolve(home, name);
  }

  static fromOptions(opts: { home?: string; profile?: string }): Profile {
    return new Profile(opts.home ?? process.env.BONUM_HOME ?? join(homedir(), '.bonum'), opts.profile ?? 'default');
  }

  get dataDir() { return join(this.dir, 'data'); }
  get backupsDir() { return join(this.dir, 'backups'); }
  get booksFile() { return join(this.dir, 'books.yaml'); }
  private get profileFile() { return join(this.dir, 'profile.json'); }
  private get stateFile() { return join(this.dir, 'state.json'); }

  exists(): boolean {
    return existsSync(this.profileFile);
  }

  create(store: ProfileJson['store'], extra: Partial<ProfileJson> = {}): void {
    mkdirSync(this.dir, { recursive: true, mode: 0o700 });
    chmodSync(this.dir, 0o700);
    mkdirSync(this.dataDir, { recursive: true });
    const json: ProfileJson = { store, createdAt: new Date().toISOString() };
    if (store === 'strand') Object.assign(json, { partyId: randomUUID(), relays: [], listen: [] }, extra);
    this.write(json);
    if (!existsSync(this.booksFile)) writeFileSync(this.booksFile, BOOKS_TEMPLATE);
  }

  write(json: ProfileJson): void {
    writeFileSync(this.profileFile, JSON.stringify(json, null, 2) + '\n');
  }

  read(): ProfileJson {
    if (!this.exists()) throw new CliError(EXIT.error, `no profile "${this.name}" at ${this.dir} (run: bonum init)`);
    return JSON.parse(readFileSync(this.profileFile, 'utf8')) as ProfileJson;
  }

  books(): BookConfig[] {
    if (!existsSync(this.booksFile)) return [];
    const doc = parseYaml(readFileSync(this.booksFile, 'utf8')) as { books?: Record<string, unknown>[] } | null;
    const base = dirname(this.booksFile);
    return (doc?.books ?? []).map((b, i) => {
      const where = `books.yaml: book ${i + 1}`;
      if (typeof b.file !== 'string' || typeof b.entity !== 'string') throw new CliError(EXIT.error, `${where} needs \`file\` and \`entity\``);
      const mode = b.mode ?? 'mirror';
      if (mode !== 'mirror' && mode !== 'merge') throw new CliError(EXIT.error, `${where}: mode must be mirror or merge`);
      return {
        name: typeof b.name === 'string' ? b.name : b.entity,
        file: resolve(base, b.file.replace(/^~(?=$|\/)/, homedir())),
        entity: b.entity,
        source: typeof b.source === 'string' ? b.source : undefined,
        mode,
      };
    });
  }

  state(): StateJson {
    const s = existsSync(this.stateFile) ? (JSON.parse(readFileSync(this.stateFile, 'utf8')) as Partial<StateJson>) : {};
    return { paused: s.paused ?? [], lastSync: s.lastSync ?? {} };
  }

  saveState(state: StateJson): void {
    writeFileSync(this.stateFile, JSON.stringify(state, null, 2) + '\n');
  }

  /**
   * Take the profile for this process: the books' storage belongs to one process at a time. A lock left by a
   * process that no longer exists is taken over. Returns the release function.
   */
  lock(): () => void {
    const file = join(this.dir, 'lock');
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        const fd = openSync(file, 'wx');
        writeFileSync(fd, `${process.pid}\n`);
        closeSync(fd);
        return () => { try { unlinkSync(file); } catch { /* already gone */ } };
      } catch (e) {
        if ((e as { code?: string }).code !== 'EEXIST') throw e;
        const pid = Number(readFileSync(file, 'utf8').trim());
        if (pid && pid !== process.pid && isAlive(pid)) {
          throw new CliError(EXIT.unavailable, `profile "${this.name}" is in use by another bonum process (pid ${pid})`);
        }
        unlinkSync(file); // stale: its process is gone
      }
    }
    throw new CliError(EXIT.unavailable, `could not lock profile "${this.name}"`);
  }
}

function isAlive(pid: number): boolean {
  try { process.kill(pid, 0); return true; } catch (e) { return (e as { code?: string }).code === 'EPERM'; }
}

const BOOKS_TEMPLATE = `# Books to keep in step with another program (design/specs/cli/commands.md § Sync).
# Paths are relative to this file; ~ is your home directory.
#
# books:
#   - file: ~/books/Kyle.gnucash
#     entity: Kyle
#     mode: mirror        # default; \`merge\` = add-only
books: []
`;
