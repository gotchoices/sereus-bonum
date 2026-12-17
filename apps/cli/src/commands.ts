// The commands (design/specs/cli/commands.md § Commands). Each is a few data-layer calls.
import { readFileSync, writeFileSync, mkdirSync, readdirSync, rmSync, existsSync, statSync } from 'node:fs';
import { join, basename } from 'node:path';
import { createHash } from 'node:crypto';
import { parseArgs } from 'node:util';
import type { Entity, Unit } from '@bonum/core/model';
import { formatForInput, presentBalance } from '@bonum/core/report';
import { splitStatements } from '@bonum/core';
import { all, run } from '@bonum/core/engine';
import { exportBooks, importNativeBooks, type BonumBooksFile } from '@bonum/core/import';
import { CliError, EXIT, usage } from './errors.js';
import { printRows, printKeyValues, note, writeOut, type OutputOptions } from './output.js';
import { openBooks, nodeFor, sources, type Books } from './host.js';
import type { Profile, BookConfig } from './profile.js';
import { CliNode } from './node.js';
import { listenForCommands } from './serve.js';
import { fileURLToPath } from 'node:url';
import { userInfo } from 'node:os';
import { decodeCadreInvitation } from '@serfab/cadre-core';

export interface Context {
  profile: Profile;
  out: OutputOptions;
  /** `--wait`: seconds to wait for a strand profile's node and books. */
  waitSeconds: number;
  /** Inside `bonum serve`: its open books (and node), used instead of opening the profile again. */
  books?: Books;
}

type Command = (ctx: Context, args: string[]) => Promise<number>;

/** Open the books for the length of `fn`, always closing them (LevelDB holds a lock while open). */
async function withBooks<T>(ctx: Context, fn: (books: Books) => Promise<T>, found?: { strandName: string }): Promise<T> {
  if (ctx.books && !found) return fn(ctx.books); // served: the books are open already, and stay open
  const books = await openBooks(ctx.profile, { waitSeconds: ctx.waitSeconds, found });
  try {
    return await fn(books);
  } finally {
    await books.close();
  }
}

/** An entity by id, unique id prefix (≥4 chars) or exact name (case-insensitive). */
async function findEntity(books: Books, ref: string): Promise<Entity> {
  const entities = await books.data.getEntities();
  const exact = entities.filter((e) => e.id === ref);
  const byName = entities.filter((e) => e.name.toLowerCase() === ref.toLowerCase());
  const byPrefix = ref.length >= 4 ? entities.filter((e) => e.id.startsWith(ref)) : [];
  const found = exact.length ? exact : byName.length ? byName : byPrefix;
  if (found.length === 1) return found[0];
  const list = (es: Entity[]) => es.map((e) => `  ${e.id}  ${e.name}`).join('\n');
  if (!found.length) throw new CliError(EXIT.name, `no entity "${ref}"${entities.length ? `; entities:\n${list(entities)}` : ''}`);
  throw new CliError(EXIT.name, `"${ref}" names ${found.length} entities:\n${list(found)}`);
}

/** "Group : Parent : Account" for every account of the entity, as the reports read. */
async function accountPaths(books: Books, entityId: string): Promise<Map<string, string>> {
  const groups = new Map((await books.data.getAccountGroups()).map((g) => [g.id, g.name]));
  const accounts = await books.data.getAccounts(entityId);
  const byId = new Map(accounts.map((a) => [a.id, a]));
  const pathOf = (id: string): string => {
    const a = byId.get(id)!;
    return a.parentId && byId.has(a.parentId) ? `${pathOf(a.parentId)} : ${a.name}` : `${groups.get(a.accountGroupId) ?? '?'} : ${a.name}`;
  };
  return new Map(accounts.map((a) => [a.id, pathOf(a.id)]));
}

const unitMap = async (books: Books) => new Map((await books.data.getUnits()).map((u) => [u.code, u] as [string, Unit]));
const decimal = (amount: number, unit: Unit | undefined) => formatForInput(amount, unit);

// --- Books and status ---------------------------------------------------------------------------------------

const init: Command = async (ctx, args) => {
  const { values } = parseArgs({ args, options: { strand: { type: 'boolean' }, join: { type: 'string' } } });
  if (ctx.profile.exists()) throw new CliError(EXIT.error, `profile "${ctx.profile.name}" already exists at ${ctx.profile.dir}`);
  if (values.strand || values.join) {
    // A new party (identity + owner key on the first start), or this device joining an existing party's cadre.
    const invitation = values.join ? decodeCadreInvitation(values.join) : undefined;
    ctx.profile.create('strand', invitation ? { partyId: invitation.partyId, joined: true } : {});
    try {
      await withNode(ctx, async (node, json) => {
        if (values.join) {
          note('joining the cadre…');
          await node.redeem(values.join);
        }
        printKeyValues([['profile', ctx.profile.name], ['dir', ctx.profile.dir], ['store', 'strand'], ['party', json.partyId],
          ['peer', node.running.peerId?.toString()], ['joined', json.joined ? 'yes' : 'no'], ['owner', node.owner ? 'yes' : 'no']], ctx.out);
      });
    } catch (e) {
      rmSync(ctx.profile.dir, { recursive: true, force: true }); // a failed join leaves no half-made profile
      throw e;
    }
    note(values.join ? 'Joined. Your books arrive from the cadre on the first command that opens them (try: bonum entities)'
      : 'Created. Found your books with: bonum found "<name>"');
    return EXIT.ok;
  }
  ctx.profile.create('local');
  await withBooks(ctx, async () => undefined); // founds the books: schema + base catalog
  printKeyValues([['profile', ctx.profile.name], ['dir', ctx.profile.dir], ['store', 'local']], ctx.out);
  note(`Created. List your GnuCash files in ${ctx.profile.booksFile}, then run: bonum sync`);
  return EXIT.ok;
};

/** Run `fn` with this strand profile's node started (no books opened), then stop it. */
async function withNode<T>(ctx: Context, fn: (node: CliNode, json: ReturnType<Profile['read']>) => Promise<T>): Promise<T> {
  const json = ctx.profile.read();
  if (json.store !== 'strand') throw new CliError(EXIT.error, 'this command is for strand profiles (bonum init --strand)');
  if (ctx.books?.node) return fn(ctx.books.node, json); // served: use the running node
  const release = ctx.profile.lock();
  const node = nodeFor(ctx.profile, ctx.waitSeconds);
  try {
    await node.start();
    return await fn(node, json);
  } finally {
    await node.stop().catch(() => undefined);
    release();
  }
}

// --- Cadre (strand profiles) ------------------------------------------------------------------------------------

const listen: Command = async (ctx, args) => {
  const json = ctx.profile.read();
  if (json.store !== 'strand') throw new CliError(EXIT.error, 'listen is for strand profiles');
  const { values, positionals } = parseArgs({ args, allowPositionals: true, options: { 'strand-port': { type: 'string' } } });
  if (positionals.length) json.listen = positionals[0] === 'none' ? [] : positionals;
  if (values['strand-port'] !== undefined) {
    const port = values['strand-port'] === 'none' ? undefined : Number(values['strand-port']);
    if (port !== undefined && !(Number.isInteger(port) && port >= 1 && port <= 65535)) throw usage('--strand-port takes a port number (1-65535) or none');
    json.strandPort = port;
  }
  if (positionals.length || values['strand-port'] !== undefined) ctx.profile.write(json);
  const rows = (json.listen ?? []).map((address) => ({ kind: 'listen', address }));
  if (json.strandPort) rows.push({ kind: 'strandPort', address: String(json.strandPort) });
  printRows(['kind', 'address'], rows, ctx.out);
  if (!json.listen?.length) note('not listening: other devices can reach this one only through a relay. Set one, e.g.: bonum listen /ip4/0.0.0.0/tcp/4002/ws --strand-port 4003');
  return EXIT.ok;
};

const relays: Command = async (ctx, args) => {
  const json = ctx.profile.read();
  if (json.store !== 'strand') throw new CliError(EXIT.error, 'relays is for strand profiles');
  const [action, addr] = args;
  const list = new Set(json.relays ?? []);
  if (action === 'add' && addr) list.add(addr);
  else if (action === 'remove' && addr) { if (!list.delete(addr)) throw new CliError(EXIT.name, `no relay ${addr}`); }
  else if (action) throw usage('usage: bonum relays [add <multiaddr> | remove <multiaddr>]');
  json.relays = [...list];
  ctx.profile.write(json);
  printRows(['multiaddr'], json.relays.map((multiaddr) => ({ multiaddr })), ctx.out);
  return EXIT.ok;
};

const devices: Command = async (ctx) => {
  const rows = await withNode(ctx, async (node) => (await node.machines()).map((m, i) => ({
    // `trusted` is cadre-core's membership check, which is always false for this device itself: blank there, not "no".
    row: i + 1, peerId: m.peerId, self: m.isSelf ? 'yes' : '', trusted: m.isSelf ? '' : m.trusted ? 'yes' : 'no',
    kind: m.alwaysOn === null ? '' : m.alwaysOn ? 'always-on' : 'device',
    lastSeen: m.lastPublishedAt ? new Date(m.lastPublishedAt).toISOString() : '',
  })));
  printRows(['row', 'peerId', 'self', 'trusted', 'kind', 'lastSeen'], rows, ctx.out);
  return EXIT.ok;
};

const ownerKeys: Command = async (ctx, args) => {
  const [action, ...rest] = args;
  if (action === 'export' || action === 'import') {
    const { values, positionals } = parseArgs({ args: rest, allowPositionals: true, options: { passphrase: { type: 'string' } } });
    if (action === 'export') {
      const exported = await withNode(ctx, (node) => node.exportOwnerKey(values.passphrase));
      printKeyValues([['publicKey', exported.publicKey], ['ownerKey', exported.exportText]], ctx.out);
      note(values.passphrase ? 'Locked with your passphrase.' : 'Not locked: anyone holding this text can act as an owner of your cadre. Consider --passphrase.');
      return EXIT.ok;
    }
    const [text] = positionals;
    if (!text) throw usage('usage: bonum owner-keys import <text> [--passphrase <p>]');
    const result = await withNode(ctx, (node) => node.importOwnerKey(text, values.passphrase));
    printKeyValues([['publicKey', result.publicKey], ['wired', result.wired ? 'yes' : 'no']], ctx.out);
    if (!result.wired) note('Stored; it takes effect once your cadre lists it as an owner.');
    return EXIT.ok;
  }
  if (action) throw usage('usage: bonum owner-keys [export [--passphrase <p>] | import <text> [--passphrase <p>]]');
  const rows = await withNode(ctx, async (node) => (await node.ownerKeys()).map((k, i) => ({
    row: i + 1, key: k.key, label: k.label ?? '', heldHere: k.heldHere ? 'yes' : '', trusted: k.trusted ? 'yes' : 'no',
  })));
  printRows(['row', 'key', 'label', 'heldHere', 'trusted'], rows, ctx.out);
  return EXIT.ok;
};

const inviteDevice: Command = async (ctx, args) => {
  const { values } = parseArgs({ args, options: { uses: { type: 'string' }, hours: { type: 'string' } } });
  const uses = values.uses ? Number(values.uses) : undefined;
  const hours = values.hours ? Number(values.hours) : undefined;
  if ((uses !== undefined && !(uses >= 1)) || (hours !== undefined && !(hours > 0))) throw usage('--uses and --hours take positive numbers');
  const result = await withNode(ctx, async (node) => {
    if (!node.listenAddrs().length && !(ctx.profile.read().relays ?? []).length) {
      throw new CliError(EXIT.error, 'this device is not reachable (no listen address or relay), so no device could redeem an invitation from it. Set one: bonum listen <multiaddr>');
    }
    return node.inviteDevice({ uses, expiresInMs: hours ? hours * 3_600_000 : undefined });
  });
  printKeyValues([['invitation', result.encoded], ['reach', JSON.stringify(result.reach)]], ctx.out);
  note('On the other device: paste it into Settings → Sereus → Join my cadre, or run: bonum init --join <invitation>\n'
    + 'This device must be online then (bonum serve, or its systemd service: docs/deploy-linux.md).');
  return EXIT.ok;
};

const serve: Command = async (ctx) => {
  // The always-on member: keep the node and books open until stopped, and run the other `bonum` commands of this
  // profile that are handed to it (serve.ts), one at a time. Under systemd: `bonum service`.
  const books = await openBooks(ctx.profile, { waitSeconds: ctx.waitSeconds, alwaysOn: true });
  const node = books.node;
  const { runCli } = await import('./main.js');
  const server = await listenForCommands(ctx.profile.dir, books, (argv, open) => runCli(argv, open));
  note(`serving profile "${ctx.profile.name}": ${node ? `peer ${node.running.peerId?.toString() ?? '?'}; listening ${node.listenAddrs().join(' ') || '(nowhere)'}; ` : 'local books; '}`
    + `other bonum commands for this profile now run here. Stop with Ctrl-C or SIGTERM.`);
  await new Promise<void>((resolve) => {
    process.once('SIGINT', resolve);
    process.once('SIGTERM', resolve);
  });
  note('stopping…');
  await new Promise<void>((resolve) => server.close(() => resolve()));
  await books.close();
  return EXIT.ok;
};

const service: Command = async (ctx, args) => {
  const { values } = parseArgs({ args, options: { system: { type: 'boolean' }, user: { type: 'string' } } });
  const bin = fileURLToPath(new URL('./bonum.js', import.meta.url));
  const home = process.env.BONUM_HOME;
  const runAs = values.user ?? userInfo().username;
  const lines = [
    '# Bonum: one always-on member of your Sereus cadre per profile (bonum@<profile>). Generated by `bonum service`.',
    '# See docs/deploy-linux.md.',
    '[Unit]',
    'Description=Bonum books (profile %i): always-on member of your Sereus cadre',
    'Wants=network-online.target',
    'After=network-online.target',
    '',
    '[Service]',
    'Type=simple',
    ...(values.system ? [`User=${runAs}`] : []),
    ...(home ? [`Environment=BONUM_HOME=${home}`] : []),
    `ExecStart=${process.execPath} ${bin} --profile %i serve`,
    'Restart=on-failure',
    'RestartSec=15',
    // serve stops cleanly on SIGTERM (closes its stores so no write is lost); give it time to.
    'TimeoutStopSec=60',
    '',
    '[Install]',
    `WantedBy=${values.system ? 'multi-user.target' : 'default.target'}`,
    '',
  ];
  writeOut(lines.join('\n'));
  note(values.system
    ? `Install: bonum service --system > /tmp/bonum@.service && sudo mv /tmp/bonum@.service /etc/systemd/system/\n`
      + `Then:    sudo systemctl daemon-reload && sudo systemctl enable --now bonum@<profile>`
    : `Install: mkdir -p ~/.config/systemd/user && bonum service > ~/.config/systemd/user/bonum@.service\n`
      + `Then:    systemctl --user daemon-reload && systemctl --user enable --now bonum@<profile>\n`
      + `And, to keep it running while you're logged out: sudo loginctl enable-linger ${runAs}`);
  return EXIT.ok;
};

const found: Command = async (ctx, args) => {
  const name = args.join(' ').trim();
  if (!name) throw usage('usage: bonum found <name>');
  const json = ctx.profile.read();
  if (json.store !== 'strand') throw new CliError(EXIT.error, 'found is for strand profiles (bonum init --strand); local books exist from init');
  if (json.strandId) throw new CliError(EXIT.error, `this profile's books are already founded: "${json.strandName}" (${json.strandId})`);
  await withBooks(ctx, async () => undefined, { strandName: name }); // founds the strand, seeds the base catalog
  const after = ctx.profile.read();
  printKeyValues([['books', name], ['strand', after.strandId]], ctx.out);
  note(`Founded. List your GnuCash files in ${ctx.profile.booksFile}, then run: bonum sync`);
  return EXIT.ok;
};

const status: Command = async (ctx) => {
  const p = ctx.profile.read();
  const state = ctx.profile.state();
  const books = ctx.profile.books();
  const entities = await withBooks(ctx, (b) => b.data.getEntities());
  const pairs: [string, string | number][] = [['profile', ctx.profile.name], ['dir', ctx.profile.dir], ['store', p.store]];
  if (p.store === 'strand') pairs.push(['party', p.partyId ?? ''], ['strand', p.strandId ? `${p.strandName} (${p.strandId})` : 'none yet']);
  pairs.push(['entities', entities.length], ['books', books.length]);
  for (const book of books) {
    const last = state.lastSync[book.name];
    const paused = state.paused.includes(book.name) || state.paused.includes('*');
    pairs.push(['book', `${book.name} (${book.mode}${paused ? ', paused' : ''}; ${last ? `last sync ${last.at}` : 'never synced'})`]);
  }
  printKeyValues(pairs, ctx.out);
  return EXIT.ok;
};

const entitiesCmd: Command = async (ctx) => {
  const rows = await withBooks(ctx, async (b) => {
    const counts = await all<{ entity_id: string; t: number; last: string | null }>(b.data.getDatabase(),
      'SELECT entity_id, count(*) t, max(date) last FROM txn GROUP BY entity_id');
    const byEntity = new Map(counts.map((c) => [c.entity_id, c]));
    const accounts = await all<{ entity_id: string; a: number }>(b.data.getDatabase(),
      'SELECT entity_id, count(*) a FROM account GROUP BY entity_id');
    const acctBy = new Map(accounts.map((c) => [c.entity_id, Number(c.a)]));
    return (await b.data.getEntities()).map((e, i) => ({
      row: i + 1, id: e.id, name: e.name, baseUnit: e.baseUnit,
      accounts: acctBy.get(e.id) ?? 0, transactions: Number(byEntity.get(e.id)?.t ?? 0), lastEntryDate: byEntity.get(e.id)?.last ?? '',
    }));
  });
  printRows(['row', 'id', 'name', 'baseUnit', 'accounts', 'transactions', 'lastEntryDate'], rows, ctx.out);
  return EXIT.ok;
};

const accountsCmd: Command = async (ctx, args) => {
  const [ref] = args;
  if (!ref) throw usage('usage: bonum accounts <entity>');
  const rows = await withBooks(ctx, async (b) => {
    const entity = await findEntity(b, ref);
    const units = await unitMap(b);
    const bs = await b.data.getBalanceSheet(entity.id);
    const balances = new Map(bs.accountBalances.map((a) => [a.accountId, a]));
    const paths = await accountPaths(b, entity.id);
    return (await b.data.getAccounts(entity.id)).map((a) => {
      const ab = balances.get(a.id);
      const raw = ab?.nativeBalance ?? ab?.balance ?? 0;
      return {
        id: a.id, path: paths.get(a.id) ?? a.name, type: ab?.accountType ?? '', unit: a.unit,
        balance: decimal(ab ? presentBalance(raw, ab.accountType) : 0, units.get(a.unit)),
      };
    });
  });
  printRows(['id', 'path', 'type', 'unit', 'balance'], rows, ctx.out);
  return EXIT.ok;
};

// --- Sync from another program --------------------------------------------------------------------------------

function readBookFile(book: Pick<BookConfig, 'file' | 'name'>): Uint8Array {
  if (!existsSync(book.file)) throw new CliError(EXIT.error, `${book.name}: no file ${book.file}`);
  return readFileSync(book.file);
}

/** Bring one file's entity in line with it (creating the entity on the first sync). */
async function syncOne(books: Books, book: Pick<BookConfig, 'file' | 'name' | 'entity' | 'mode'>, bytes = readBookFile(book)) {
  const t0 = performance.now();
  const parsed = await books.imports.parse(book.file, bytes);
  const existing = (await books.data.getEntities()).filter((e) => e.name.toLowerCase() === book.entity.toLowerCase());
  if (existing.length > 1) throw new CliError(EXIT.name, `${book.name}: ${existing.length} entities are named "${book.entity}"`);
  const result = await books.imports.sync(parsed, existing.length ? { entityId: existing[0].id } : { entityName: book.entity }, book.mode);
  return { result, ms: Math.round(performance.now() - t0) };
}

const SYNC_COLUMNS = ['book', 'entity', 'created', 'updated', 'deleted', 'unchanged', 'incomplete', 'ms', 'status'];

const sha256 = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');

const sync: Command = async (ctx, argv) => {
  const { values, positionals: args } = parseArgs({ args: argv, allowPositionals: true, options: { force: { type: 'boolean' } } });
  const configured = ctx.profile.books();
  if (!configured.length) {
    note(`No books configured. Add them to ${ctx.profile.booksFile}, for example:\n\nbooks:\n  - file: ~/books/Kyle.gnucash\n    entity: Kyle`);
    return EXIT.ok;
  }
  const unknown = args.filter((a) => !configured.some((b) => b.name === a));
  if (unknown.length) throw new CliError(EXIT.name, `not in books.yaml: ${unknown.join(', ')}`);
  const state = ctx.profile.state();
  const chosen = configured.filter((b) => (!args.length || args.includes(b.name)));
  const paused = (b: BookConfig) => state.paused.includes('*') || state.paused.includes(b.name);

  let review = false;
  const rows: Record<string, string | number>[] = [];
  await withBooks(ctx, async (books) => {
    for (const book of chosen) {
      if (paused(book)) { note(`${book.name}: paused (bonum resume ${book.name})`); continue; }
      const t0 = performance.now();
      const bytes = readBookFile(book);
      const hash = sha256(bytes);
      const last = state.lastSync[book.name];
      // The same bytes, synced the same way into an entity that's still there: nothing can have changed on the
      // source side, so skip the parse and compare. (Bonum-side edits to a mirrored entity then survive until the
      // file changes; --force does a full pass regardless.)
      if (!values.force && last?.sha256 === hash && last.mode === book.mode && last.entityId
          && await books.data.getEntity(last.entityId)) {
        rows.push({
          book: book.name, entity: book.entity, created: 0, updated: 0, deleted: 0, unchanged: last.created + (last.updated ?? 0) + last.existing,
          incomplete: last.incomplete, ms: Math.round(performance.now() - t0), status: 'unchanged',
        });
        if (last.incomplete) review = true;
        continue;
      }
      const { result, ms } = await syncOne(books, book, bytes);
      if (result.incomplete) review = true;
      rows.push({
        book: book.name, entity: book.entity, created: result.transactionsImported, updated: result.transactionsUpdated,
        deleted: result.transactionsDeleted, unchanged: result.transactionsDuplicate, incomplete: result.incomplete, ms,
        status: 'synced',
      });
      state.lastSync[book.name] = {
        at: new Date().toISOString(), sha256: hash, mode: book.mode, entityId: result.entityId,
        created: result.transactionsImported, updated: result.transactionsUpdated,
        deleted: result.transactionsDeleted, existing: result.transactionsDuplicate, incomplete: result.incomplete, ms,
      };
      ctx.profile.saveState(state);
    }
  });
  printRows(SYNC_COLUMNS, rows, ctx.out);
  if (review) note('Some transactions were left for review: finish them in the web app\'s import screen.');
  return review ? EXIT.review : EXIT.ok;
};

const importCmd: Command = async (ctx, args) => {
  const { values, positionals } = parseArgs({ args, allowPositionals: true, options: { entity: { type: 'string' } } });
  const [file] = positionals;
  if (!file || !values.entity) throw usage('usage: bonum import <file> --entity <name>');
  const { result, ms } = await withBooks(ctx, (books) => syncOne(books, { file, name: basename(file), entity: values.entity!, mode: 'merge' }));
  printRows(SYNC_COLUMNS, [{
    book: basename(file), entity: values.entity, created: result.transactionsImported, updated: 0, deleted: 0,
    unchanged: result.transactionsDuplicate, incomplete: result.incomplete, ms, status: 'synced',
  }], ctx.out);
  return result.incomplete ? EXIT.review : EXIT.ok;
};

function pauseOrResume(pause: boolean): Command {
  return async (ctx, args) => {
    const state = ctx.profile.state();
    const names = args.length ? args : ['*'];
    const known = new Set(ctx.profile.books().map((b) => b.name));
    const unknown = names.filter((n) => n !== '*' && !known.has(n));
    if (unknown.length) throw new CliError(EXIT.name, `not in books.yaml: ${unknown.join(', ')}`);
    const set = new Set(state.paused);
    for (const n of names) pause ? set.add(n) : set.delete(n);
    if (!pause && !args.length) set.clear(); // `resume` with no names resumes everything
    state.paused = [...set];
    ctx.profile.saveState(state);
    note(state.paused.length ? `paused: ${state.paused.map((n) => (n === '*' ? 'all books' : n)).join(', ')}` : 'nothing paused');
    return EXIT.ok;
  };
}

const sourcesCmd: Command = async (ctx) => {
  printRows(['id', 'name', 'extensions'], sources.map((s) => ({ id: s.id, name: s.name, extensions: s.extensions.join(' ') })), ctx.out);
  return EXIT.ok;
};

// --- SQL and reports -------------------------------------------------------------------------------------------

const ROW_STATEMENT = /^\s*(select|with|pragma|explain|values)\b/i;

const sql: Command = async (ctx, args) => {
  const { values, positionals } = parseArgs({ args, allowPositionals: true, options: { file: { type: 'string', short: 'f' } } });
  const text = values.file ? readFileSync(values.file, 'utf8') : positionals.join(' ');
  if (!text.trim()) throw usage("usage: bonum sql '<query>'  |  bonum sql -f <file>");
  await withBooks(ctx, async (books) => {
    const db = books.data.getDatabase();
    for (const statement of splitStatements(text)) {
      if (!ROW_STATEMENT.test(statement)) { await run(db, statement); continue; }
      const rows = await all<Record<string, unknown>>(db, statement);
      const columns = rows.length ? Object.keys(rows[0]) : [];
      printRows(columns, rows.map((r) => Object.fromEntries(columns.map((c) => [c, sqlValue(r[c])]))), ctx.out);
    }
  });
  return EXIT.ok;
};

const sqlValue = (v: unknown) =>
  v === null || v === undefined ? null : typeof v === 'bigint' ? v.toString() : v instanceof Uint8Array ? Buffer.from(v).toString('hex') : (v as string | number);

const report: Command = async (ctx, args) => {
  const [kind, ...rest] = args;
  const { values } = parseArgs({ args: rest, options: {
    entity: { type: 'string' }, 'as-of': { type: 'string' }, from: { type: 'string' }, to: { type: 'string' },
  } });
  if (!values.entity || (kind !== 'balance-sheet' && kind !== 'income')) {
    throw usage('usage: bonum report balance-sheet --entity <name> [--as-of <date>]\n       bonum report income --entity <name> --from <date> --to <date>');
  }
  if (kind === 'income' && (!values.from || !values.to)) throw usage('report income needs --from and --to');
  const rows = await withBooks(ctx, async (books) => {
    const entity = await findEntity(books, values.entity!);
    const units = await unitMap(books);
    const bs = kind === 'income'
      ? await books.data.getBalanceSheet(entity.id, values.to, values.from)
      : await books.data.getBalanceSheet(entity.id, values['as-of']);
    const wanted = kind === 'income' ? ['INCOME', 'EXPENSE'] : ['ASSET', 'LIABILITY', 'EQUITY'];
    const paths = await accountPaths(books, entity.id);
    return bs.accountBalances
      .filter((a) => wanted.includes(a.accountType))
      .map((a) => ({
        type: a.accountType, account: paths.get(a.accountId) ?? a.accountName, unit: a.unit,
        balance: decimal(presentBalance(a.balance, a.accountType), units.get(a.unit)),
      }))
      .sort((x, y) => wanted.indexOf(x.type) - wanted.indexOf(y.type) || x.account.localeCompare(y.account));
  });
  printRows(['type', 'account', 'unit', 'balance'], rows, ctx.out);
  return EXIT.ok;
};

// --- Backup and restore ----------------------------------------------------------------------------------------

const exportCmd: Command = async (ctx, args) => {
  const [ref, file] = args;
  if (!ref) throw usage('usage: bonum export <entity> [<file>]');
  const dump = await withBooks(ctx, async (books) => exportBooks(books.data, (await findEntity(books, ref)).id));
  const text = JSON.stringify(dump, null, 2) + '\n';
  if (file) writeFileSync(file, text); else writeOut(text);
  return EXIT.ok;
};

const backup: Command = async (ctx, args) => {
  const { values } = parseArgs({ args, options: { keep: { type: 'string' } } });
  const keep = values.keep ? Number(values.keep) : 30;
  if (!Number.isInteger(keep) || keep < 1) throw usage('--keep must be a positive whole number');
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const dir = join(ctx.profile.backupsDir, stamp);
  const rows = await withBooks(ctx, async (books) => {
    mkdirSync(dir, { recursive: true });
    const out = [];
    for (const e of await books.data.getEntities()) {
      const file = join(dir, `${e.id}.json`);
      const dump = await exportBooks(books.data, e.id);
      writeFileSync(file, JSON.stringify(dump) + '\n');
      out.push({ entity: e.name, transactions: dump.transactions.length, file });
    }
    return out;
  });
  const snapshots = readdirSync(ctx.profile.backupsDir).filter((n) => statSync(join(ctx.profile.backupsDir, n)).isDirectory()).sort();
  for (const old of snapshots.slice(0, Math.max(0, snapshots.length - keep))) rmSync(join(ctx.profile.backupsDir, old), { recursive: true, force: true });
  printRows(['entity', 'transactions', 'file'], rows, ctx.out);
  return EXIT.ok;
};

const restore: Command = async (ctx, args) => {
  const { values, positionals } = parseArgs({ args, allowPositionals: true, options: { entity: { type: 'string' } } });
  const [file] = positionals;
  if (!file) throw usage('usage: bonum restore <file> [--entity <name>]');
  const dump = JSON.parse(readFileSync(file, 'utf8')) as BonumBooksFile;
  if (values.entity) dump.entity = { ...dump.entity, name: values.entity };
  const id = await withBooks(ctx, (books) => importNativeBooks(books.data, dump));
  printKeyValues([['entity', dump.entity.name], ['id', id]], ctx.out);
  return EXIT.ok;
};

export const COMMANDS: Record<string, { run: Command; help: string }> = {
  init: { run: init, help: 'init [--strand]               create this profile: local books, or a Sereus party' },
  found: { run: found, help: 'found <name>                  found this party\'s books (strand profiles)' },
  'invite-device': { run: inviteDevice, help: 'invite-device [--uses n] [--hours h]  invite another device into this cadre' },
  devices: { run: devices, help: 'devices                       the machines of this cadre' },
  'owner-keys': { run: ownerKeys, help: 'owner-keys [export|import]    the party\'s owner keys; export or import this device\'s' },
  listen: { run: listen, help: 'listen [<multiaddr>… | none] [--strand-port n|none]  where this device accepts connections' },
  relays: { run: relays, help: 'relays [add|remove <addr>]    relays this device uses to be reachable' },
  serve: { run: serve, help: 'serve                         keep this device online; runs this profile\'s other commands' },
  service: { run: service, help: 'service [--system] [--user u] print a systemd unit (bonum@<profile>)' },
  status: { run: status, help: 'status                        profile, books, last sync' },
  entities: { run: entitiesCmd, help: 'entities                      list entities' },
  accounts: { run: accountsCmd, help: 'accounts <entity>             chart of accounts with balances' },
  sync: { run: sync, help: 'sync [--force] [<book>…]      bring configured books in line with their source files' },
  pause: { run: pauseOrResume(true), help: 'pause [<book>…]               stop syncing a book (or all)' },
  resume: { run: pauseOrResume(false), help: 'resume [<book>…]              start syncing again' },
  import: { run: importCmd, help: 'import <file> --entity <name> one-off add-only merge of a file' },
  sources: { run: sourcesCmd, help: 'sources                       source formats this installation reads' },
  sql: { run: sql, help: "sql '<query>' | sql -f <file>  run SQL against the books" },
  report: { run: report, help: 'report balance-sheet|income   --entity <name> [--as-of | --from --to]' },
  export: { run: exportCmd, help: 'export <entity> [<file>]      write native books (JSON)' },
  backup: { run: backup, help: 'backup [--keep <n>]           snapshot every entity' },
  restore: { run: restore, help: 'restore <file> [--entity <n>] restore native books as a new entity' },
};
