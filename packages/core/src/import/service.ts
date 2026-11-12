import type {
  ParsedBooks, ParsedAccount, ImportResult, ImportOptions,
  ResolvedAccount, PreviewTransaction, PreviewEntry, MergePlan, ImportSource, SyncResult, SyncMode,
} from './types.js';
import type { AccountGroup, AccountType, Account, Transaction, Entry, Unit, Exchange, DataService } from '../model/index.js';
import { log } from '../log/index.js';

/**
 * Import service — parses external books and MERGES them into a target entity.
 * See design/specs/domain/import.md (Merge Model) and web/screens/import.md.
 *
 * Flow (driven by the import screen):
 *   parse → buildMergePlan (resolve accounts + classify transactions) → executeMerge.
 * Import is idempotent: re-importing an unchanged source writes nothing.
 *
 * The host hands it the data service and the source modules it includes (docs/app-family.md).
 */
export interface ImportServiceOptions {
  /** The data service to read and write through (resolved lazily, on first use). */
  data: () => Promise<DataService>;
  /** The source formats this app reads. */
  sources: readonly ImportSource[];
}

export class ImportService {
  private readonly data: () => Promise<DataService>;
  readonly sources: readonly ImportSource[];

  constructor(options: ImportServiceOptions) {
    this.data = options.data;
    this.sources = options.sources;
  }

  // ---------------------------------------------------------------------------
  // Parsing
  // ---------------------------------------------------------------------------

  /** The installed source that reads this file name, if any. */
  sourceFor(fileName: string): ImportSource | undefined {
    const name = fileName.toLowerCase();
    return this.sources.find((src) => src.extensions.some((ext) => name.endsWith(ext)));
  }

  /** Parse a whole file with the source that reads its extension. */
  async parse(fileName: string, bytes: Uint8Array): Promise<ParsedBooks> {
    const source = this.sourceFor(fileName);
    if (!source) throw new Error('Unsupported file type');
    log.data.info(`[Import] Parsing ${source.name} file:`, fileName);
    return source.parse(bytes);
  }

  // ---------------------------------------------------------------------------
  // Entity target
  // ---------------------------------------------------------------------------

  /** Create a new entity or return the chosen existing one. */
  async createOrGetEntity(options: ImportOptions, parsed: ParsedBooks): Promise<string> {
    const ds = await this.data();
    if (options.entityId) return options.entityId;
    if (!options.entityName) throw new Error('No target entity provided');
    const baseUnit = this.pickBaseUnit(parsed);
    const entity = await ds.createEntity({
      name: options.entityName,
      baseUnit,
      description: `Imported from ${parsed.sourceName ?? 'another program'}`,
      fiscalYearEnd: '12-31',
    });
    log.data.info('[Import] Created entity', entity.id, 'baseUnit', baseUnit);
    return entity.id;
  }

  /**
   * The entity's default display unit. It must be the book's CURRENCY: matching on "looks like a
   * 3-letter code" picks a ticker (AEF) out of an investment book, which then fails the entity's
   * unit FK. Prefer the currency the most accounts are denominated in.
   */
  private pickBaseUnit(parsed: ParsedBooks): string {
    const currencies = new Set(parsed.commodities.filter((c) => c.isCurrency).map((c) => c.id));
    if (currencies.size === 0) return 'USD';

    const uses = new Map<string, number>();
    for (const a of parsed.accounts) {
      if (a.unitCode && currencies.has(a.unitCode)) uses.set(a.unitCode, (uses.get(a.unitCode) ?? 0) + 1);
    }
    const ranked = [...uses.entries()].sort((x, y) => y[1] - x[1]);
    return ranked[0]?.[0] ?? (currencies.has('USD') ? 'USD' : [...currencies][0]);
  }

  // ---------------------------------------------------------------------------
  // Merge plan: resolve accounts + classify transactions
  // ---------------------------------------------------------------------------

  /**
   * Build the merge plan (accounts + transaction dispositions) WITHOUT writing anything.
   * `targetEntityId` null → planning a brand-new entity (nothing exists yet, so everything is new);
   * the entity is created only at executeMerge time so a cancelled preview leaves no empty entity.
   */
  async buildMergePlan(parsed: ParsedBooks, targetEntityId: string | null): Promise<MergePlan> {
    const ds = await this.data();
    const groups = await ds.getAccountGroups();
    const existingAccounts = targetEntityId ? await ds.getAccounts(targetEntityId) : [];
    const existingTxns = targetEntityId ? await ds.getTransactions(targetEntityId) : [];

    // Existing identity indexes for merge/dedup.
    const acctBySourceId = new Map<string, string>();
    const acctByName = new Map<string, string>();
    for (const a of existingAccounts) {
      if (a.sourceId) acctBySourceId.set(a.sourceId, a.id);
      acctByName.set(a.name.toLowerCase(), a.id);
    }
    const txnSourceIds = new Set<string>();
    for (const t of existingTxns) if (t.sourceId) txnSourceIds.add(t.sourceId);

    const resolved = this.resolveAccounts(parsed, groups, acctBySourceId, acctByName);
    const resolvedByGuid = new Map(resolved.map((r) => [r.sourceGuid, r]));
    const transactions = this.classifyTransactions(parsed, resolvedByGuid, txnSourceIds);

    const counts = { exists: 0, new: 0, incomplete: 0 };
    for (const t of transactions) counts[t.disposition]++;

    return {
      entityId: targetEntityId ?? '', units: parsed.commodities, rates: parsed.rates,
      resolved, transactions, counts,
    };
  }

  /**
   * Resolve each source account. General source levels whose names match a Bonum catalog group
   * (e.g. "Fixed Assets", "Current Assets") map to that shared group and create NO account; specific
   * levels below the nearest such group become entity accounts nested via parentId (e.g.
   * `Fixed Assets:Jeppson:AOF Loan` → group "Fixed Assets", account "Jeppson" with child "AOF Loan").
   * See design/specs/domain/import.md (Account Mapping) — this preserves the source hierarchy without
   * polluting the globally-shared group catalog with per-entity names.
   */
  private resolveAccounts(
    parsed: ParsedBooks,
    groups: AccountGroup[],
    acctBySourceId: Map<string, string>,
    acctByName: Map<string, string>,
  ): ResolvedAccount[] {
    const accByGuid = new Map(parsed.accounts.map((a) => [a.guid, a]));
    const groupById = new Map(groups.map((g) => [g.id, g]));
    const groupByName = new Map(groups.map((g) => [g.name.toLowerCase(), g]));
    const topGroupByType = new Map<AccountType, AccountGroup>();
    for (const g of groups) if (!g.parentId) topGroupByType.set(g.accountType, g);

    const parentOf = (a: ParsedAccount): ParsedAccount | undefined =>
      a.parentGuid ? accByGuid.get(a.parentGuid) : undefined;

    // Which source accounts are referenced by transaction entries, and which are ancestors of one.
    const usedGuids = new Set<string>();
    for (const t of parsed.transactions) for (const e of t.entries) usedGuids.add(e.accountGuid);
    const ancestorOfUsed = new Set<string>();
    for (const guid of usedGuids) {
      let cur = accByGuid.get(guid) && parentOf(accByGuid.get(guid)!);
      while (cur) { ancestorOfUsed.add(cur.guid); cur = parentOf(cur); }
    }

    // A source node is represented by a catalog group (not an account) only if its name matches a
    // catalog group AND it is NOT posted to directly. A node with its own postings must become an
    // account — a group can't hold a balance — otherwise it splits into a group PLUS a same-named
    // sibling account (the "Vehicles" duplicate). When it becomes an account, its children nest under
    // it as sub-accounts and its direct balance shows on the account's "(direct)" row.
    const isGroupNode = (a: ParsedAccount): boolean =>
      groupByName.has(a.name.toLowerCase()) && !usedGuids.has(a.guid);

    const groupPath = (g: AccountGroup): string => {
      const parts: string[] = [];
      let cur: AccountGroup | undefined = g;
      while (cur) { parts.unshift(cur.name); cur = cur.parentId ? groupById.get(cur.parentId) : undefined; }
      return parts.join(' : ');
    };
    const sourcePathOf = (a: ParsedAccount): string => {
      const parts: string[] = [];
      let cur: ParsedAccount | undefined = a;
      while (cur) { parts.unshift(cur.name); cur = parentOf(cur); }
      return parts.join(':');
    };

    // A source node becomes a Bonum account iff it's used, or it's a non-group intermediate that a
    // used account descends from (so the parent chain is preserved). Group nodes never do.
    const becomesAccount = (a: ParsedAccount): boolean =>
      usedGuids.has(a.guid) || (ancestorOfUsed.has(a.guid) && !isGroupNode(a));

    // Group + boundary for an account node: nearest STRICT ancestor that is a group node.
    const boundaryFor = (a: ParsedAccount): { group?: AccountGroup; boundaryGuid?: string } => {
      let cur = parentOf(a);
      while (cur) {
        if (isGroupNode(cur)) return { group: groupByName.get(cur.name.toLowerCase()), boundaryGuid: cur.guid };
        cur = parentOf(cur);
      }
      return { group: a.accountType ? topGroupByType.get(a.accountType) : undefined };
    };

    // Nearest strict ancestor (above a, below the group boundary) that is itself an account node.
    const parentAccountGuid = (a: ParsedAccount, boundaryGuid?: string): string | undefined => {
      let cur = parentOf(a);
      while (cur && cur.guid !== boundaryGuid) {
        if (becomesAccount(cur)) return cur.guid;
        cur = parentOf(cur);
      }
      return undefined;
    };

    return parsed.accounts.map((a): ResolvedAccount => {
      const base = {
        sourceGuid: a.guid,
        sourceName: a.name,
        sourcePath: sourcePathOf(a),
        unitCode: a.unitCode,
        usedInTransactions: usedGuids.has(a.guid),
      };
      // Already imported (stored source id) or same-name existing account. Its placement in the source is
      // recorded too, so a mirror can follow a rename or a move.
      const existingId = acctBySourceId.get(a.guid) ?? acctByName.get(a.name.toLowerCase());
      if (existingId) {
        const placement = becomesAccount(a) ? boundaryFor(a) : undefined;
        return {
          ...base, disposition: 'existing', existingAccountId: existingId,
          ...(placement?.group ? { sourcePlacement: {
            groupId: placement.group.id, name: a.name, parentSourceGuid: parentAccountGuid(a, placement.boundaryGuid),
          } } : {}),
        };
      }
      // Group nodes / unused containers create no account.
      if (!becomesAccount(a)) return { ...base, disposition: 'skip' };
      // Create an entity account under the resolved group, nested under any intermediate parent.
      const { group, boundaryGuid } = boundaryFor(a);
      if (!group) return { ...base, disposition: 'unresolved' };
      return {
        ...base, disposition: 'create',
        targetGroupId: group.id, targetGroupPath: groupPath(group), targetAccountName: a.name,
        parentSourceGuid: parentAccountGuid(a, boundaryGuid),
      };
    });
  }

  /** Classify each source transaction against the target's current books. */
  private classifyTransactions(
    parsed: ParsedBooks,
    resolvedByGuid: Map<string, ResolvedAccount>,
    txnSourceIds: Set<string>,
  ): PreviewTransaction[] {
    return parsed.transactions.map((t): PreviewTransaction => {
      const entries: PreviewEntry[] = t.entries.map((e) => {
        const r = resolvedByGuid.get(e.accountGuid);
        return {
          accountGuid: e.accountGuid, accountId: r?.existingAccountId,
          amount: e.amount, value: e.value, note: e.memo,
          sourceGuid: e.guid, reconcileState: e.reconcileState, reconcileDate: e.reconcileDate,
        };
      });
      // The reckoning unit is only meaningful when the transaction actually spans units; a
      // single-unit transaction stores neither it nor any entry value (see domain/units.md).
      const units = new Set(t.entries.map((e) => resolvedByGuid.get(e.accountGuid)?.unitCode ?? t.valueUnit));
      const multiUnit = units.size > 1 || (units.size === 1 && !units.has(t.valueUnit));
      const base = {
        sourceGuid: t.guid, date: t.date, description: t.description, reference: t.reference,
        valueUnit: multiUnit ? t.valueUnit : undefined, entries,
      };
      if (txnSourceIds.has(t.guid)) return { ...base, disposition: 'exists' };

      // Incomplete if any account is unresolved, or the entries don't balance.
      const unresolved = t.entries.find((e) => {
        const r = resolvedByGuid.get(e.accountGuid);
        return !r || r.disposition === 'unresolved';
      });
      if (unresolved) return { ...base, disposition: 'incomplete', reason: 'An account could not be mapped' };
      // Balance is always checked in the reckoning unit: 100 shares and -$283 only cancel as values.
      const sum = t.entries.reduce((s, e) => s + e.value, 0);
      if (sum !== 0) return { ...base, disposition: 'incomplete', reason: `Entries do not balance (off by ${sum})` };

      return { ...base, disposition: 'new' };
    });
  }

  // ---------------------------------------------------------------------------
  // Execute the merge
  // ---------------------------------------------------------------------------

  /**
   * Write the merge: create needed accounts (with source identity), then write the given
   * transactions (New + user-completed, not excluded), each stamped with its source id.
   * Writes go through a single atomic `DataService.bulkImport` (one BEGIN…COMMIT).
   */
  async executeMerge(plan: MergePlan, transactionsToWrite: PreviewTransaction[]): Promise<ImportResult> {
    const ds = await this.data();
    const result: ImportResult = {
      entityId: plan.entityId, accountsCreated: 0, accountsMatched: 0, accountsSkipped: 0,
      transactionsImported: 0, transactionsDuplicate: plan.counts.exists, transactionsReview: [], errors: [],
    };
    const ts = new Date().toISOString();
    const accounts = await this.prepareAccounts(ds, plan, ts);
    Object.assign(result, { accountsCreated: accounts.created.length, accountsMatched: accounts.matched, accountsSkipped: accounts.skipped });

    // Build the transactions + entries to write.
    const transactions: Transaction[] = [];
    const entries: Entry[] = [];
    for (const t of transactionsToWrite) {
      if (t.excluded || t.disposition === 'exists') continue;
      const rows = buildTxnRows(t, crypto.randomUUID(), plan.entityId, accounts.idOf, ts);
      if (!rows) {
        result.errors.push(`Skipped transaction ${t.sourceGuid}: unmapped account`);
        continue;
      }
      transactions.push(rows.txn);
      entries.push(...rows.entries);
      result.transactionsImported++;
    }
    const { units, rates } = await this.prepareUnitsAndRates(ds, plan);

    // One atomic write.
    try {
      await ds.bulkImport({ units, accounts: accounts.created, transactions, entries, rates });
      log.data.info(`[Import] Merge complete: +${units.length} units, +${result.accountsCreated} accts, +${result.transactionsImported} txns, +${rates.length} rates (${result.transactionsDuplicate} already present)`);
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Unknown error';
      log.data.error('[Import] Merge failed (rolled back):', error);
      result.errors.push(message);
      result.accountsCreated = 0;
      result.transactionsImported = 0;
    }
    return result;
  }

  /**
   * The plan's accounts as Bonum rows: matched existing ones keep their ids, to-create ones get fresh ids up
   * front (so a parent created in the same batch can be pointed at), ordered parents-first, each nested
   * account forced into its parent's group (single-path invariant).
   */
  private async prepareAccounts(ds: DataService, plan: MergePlan, ts: string) {
    const entity = await ds.getEntity(plan.entityId);
    const fallbackUnit = entity?.baseUnit ?? 'USD';
    const guidToId = new Map<string, string>();
    let matched = 0, skipped = 0;
    const creates = plan.resolved.filter((r) => r.disposition === 'create' && r.targetGroupId);
    for (const r of plan.resolved) {
      if (r.disposition === 'existing' && r.existingAccountId) { guidToId.set(r.sourceGuid, r.existingAccountId); matched++; }
      else if (r.disposition === 'skip' || r.disposition === 'unresolved') skipped++;
    }
    for (const r of creates) guidToId.set(r.sourceGuid, crypto.randomUUID());
    const created = topoSortByParent(creates.map((r): Account => ({
      id: guidToId.get(r.sourceGuid)!, entityId: plan.entityId, accountGroupId: r.targetGroupId!,
      parentId: r.parentSourceGuid ? guidToId.get(r.parentSourceGuid) : undefined,
      // A stock account holds shares, not dollars — take the source commodity, not the base unit.
      name: r.targetAccountName ?? r.sourceName, unit: r.unitCode ?? fallbackUnit, isActive: true,
      sourceId: r.sourceGuid, createdAt: ts, updatedAt: ts,
    })));
    // Seed with existing accounts' groups so children of a pre-existing matched account resolve correctly.
    const seedGroups = new Map((await ds.getAccounts(plan.entityId)).map((a) => [a.id, a.accountGroupId]));
    normalizeAccountGroupsToParent(created, seedGroups);
    return { created, matched, skipped, guidToId, idOf: (guid: string) => guidToId.get(guid), fallbackUnit };
  }

  /** Units the books still lack, and the source's reference rates that aren't already stored. */
  private async prepareUnitsAndRates(ds: DataService, plan: MergePlan): Promise<{ units: Unit[]; rates: Exchange[] }> {
    // Units must exist before the accounts and transactions that reference them.
    const existingUnits = new Set((await ds.getUnits()).map((u) => u.code));
    const units: Unit[] = plan.units
      .filter((c) => !existingUnits.has(c.id))
      .map((c) => ({ code: c.id, name: c.name, symbol: c.symbol, unitType: c.unitType, displayDivisor: c.displayDivisor }));
    const knownUnits = new Set([...existingUnits, ...units.map((u) => u.code)]);
    // Reference rates for units we actually hold; skip quotes naming a unit we never created, and quotes already
    // stored (re-importing a file must not duplicate its whole price database).
    const rateKey = (r: { date: string; unitA: string; unitB: string; n: number; d: number }) => `${r.date}|${r.unitA}|${r.unitB}|${r.n}/${r.d}`;
    const stored = new Set((await ds.getExchangeRates()).map((r) =>
      rateKey({ date: r.date, unitA: r.unitA, unitB: r.unitB, n: r.rateNumerator, d: r.rateDenominator })));
    const rates: Exchange[] = [];
    for (const r of plan.rates) {
      const key = rateKey({ date: r.date, unitA: r.unitA, unitB: r.unitB, n: r.numerator, d: r.denominator });
      if (!knownUnits.has(r.unitA) || !knownUnits.has(r.unitB) || stored.has(key)) continue;
      stored.add(key);
      rates.push({
        id: crypto.randomUUID(), date: r.date, unitA: r.unitA, unitB: r.unitB,
        rateNumerator: r.numerator, rateDenominator: r.denominator, source: 'MARKET' as const, notes: r.source,
      });
    }
    return { units, rates };
  }

  /**
   * Non-interactive sync, for automation (`bonum sync`). `merge` is the import screen's plan and write, with
   * every Incomplete transaction left out (never guessed at) and counted. `mirror` makes the entity identical to
   * the source (see `mirror`). If writing into a NEW entity fails, the empty entity is removed again, as the
   * screen does.
   */
  async sync(parsed: ParsedBooks, target: { entityId: string } | { entityName: string }, mode: SyncMode = 'merge'): Promise<SyncResult> {
    const ds = await this.data();
    const isNew = !('entityId' in target);
    const entityId = isNew ? await this.createOrGetEntity({ entityName: target.entityName }, parsed) : target.entityId;
    try {
      if (mode === 'mirror') return { ...(await this.mirror(parsed, entityId)), created: isNew };
      const plan = await this.buildMergePlan(parsed, isNew ? null : entityId);
      const toWrite = plan.transactions.filter((t) => t.disposition === 'new');
      const result = plan.counts.new === 0 && !isNew
        ? { entityId, accountsCreated: 0, accountsMatched: 0, accountsSkipped: 0, transactionsImported: 0,
            transactionsDuplicate: plan.counts.exists, transactionsReview: [], errors: [] }
        : await this.executeMerge({ ...plan, entityId }, toWrite);
      if (result.errors.length) throw new Error(result.errors.join('; '));
      return { ...result, created: isNew, incomplete: plan.counts.incomplete,
        transactionsUpdated: 0, transactionsDeleted: 0, accountsUpdated: 0, accountsDeleted: 0 };
    } catch (e) {
      if (isNew) await ds.deleteEntity(entityId).catch(() => { /* best effort; the error below matters */ });
      throw e;
    }
  }

  /**
   * Make the entity identical to its source (design/specs/domain/import.md § Mirror). New source transactions
   * are created; a transaction the source changed is replaced under its existing id; transactions the source
   * no longer has are deleted, including ones created in Bonum. Accounts follow the source's renames and moves,
   * and accounts nothing refers to any more are deleted. An unchanged source writes nothing.
   *
   * Steps, each atomic: (1) one bulk write: new and changed transactions, deletions, new accounts, renames;
   * (2) account moves (moveAccountSubtree; a move can target an account created in step 1); (3) orphan
   * accounts, children first. If a run fails part-way, the next run converges.
   */
  async mirror(parsed: ParsedBooks, entityId: string): Promise<Omit<SyncResult, 'created'>> {
    const ds = await this.data();
    const plan = { ...(await this.buildMergePlan(parsed, entityId)), entityId };
    const ts = new Date().toISOString();
    const accounts = await this.prepareAccounts(ds, plan, ts);

    const storedTxns = await ds.getTransactions(entityId);
    const storedEntries = new Map<string, Entry[]>();
    for (const e of await ds.getEntriesForEntity(entityId)) {
      (storedEntries.get(e.transactionId) ?? storedEntries.set(e.transactionId, []).get(e.transactionId)!).push(e);
    }
    const storedBySource = new Map(storedTxns.filter((t) => t.sourceId).map((t) => [t.sourceId!, t]));
    const sourceTxnIds = new Set(parsed.transactions.map((t) => t.guid));

    const transactions: Transaction[] = [];
    const entries: Entry[] = [];
    const deleteTransactionIds: string[] = [];
    const kept: Transaction[] = []; // stored transactions that stay as they are
    let created = 0, updated = 0, unchanged = 0, incomplete = 0;
    const write = (rows: { txn: Transaction; entries: Entry[] }) => { transactions.push(rows.txn); entries.push(...rows.entries); };

    for (const t of plan.transactions) {
      const stored = storedBySource.get(t.sourceGuid);
      if (t.disposition === 'new') {
        const rows = buildTxnRows(t, crypto.randomUUID(), entityId, accounts.idOf, ts);
        if (rows) { write(rows); created++; } else incomplete++;
        continue;
      }
      if (!stored) { incomplete++; continue; } // incomplete and never imported: nothing to mirror yet
      // Already imported: rebuild what it would be today and replace it only if that differs. A source change
      // that leaves it unmappable or unbalanced keeps the stored version and is counted for review.
      const rows = buildTxnRows(t, stored.id, entityId, accounts.idOf, ts, stored.createdAt);
      const balanced = t.entries.reduce((sum, e) => sum + e.value, 0) === 0;
      if (t.disposition === 'incomplete' || !rows || !balanced) { kept.push(stored); incomplete++; continue; }
      if (sameTxn(rows, stored, storedEntries.get(stored.id) ?? [])) { kept.push(stored); unchanged++; continue; }
      deleteTransactionIds.push(stored.id);
      write(rows);
      updated++;
    }
    // Orphans: stored transactions the source no longer has (or never had: created in Bonum).
    let deleted = 0;
    for (const t of storedTxns) {
      if (!t.sourceId || !sourceTxnIds.has(t.sourceId)) { deleteTransactionIds.push(t.id); deleted++; }
    }

    // Accounts: renames and unit changes ride in the bulk write; moves come after it.
    const storedAccounts = await ds.getAccounts(entityId);
    const storedById = new Map(storedAccounts.map((a) => [a.id, a]));
    const updateAccounts: Array<Pick<Account, 'id' | 'name' | 'unit'>> = [];
    const moves: { id: string; groupId: string; parentId: string | null }[] = [];
    for (const r of plan.resolved) {
      const a = r.existingAccountId ? storedById.get(r.existingAccountId) : undefined;
      if (!a || !r.sourcePlacement) continue;
      const unit = r.unitCode ?? a.unit;
      if (a.name !== r.sourcePlacement.name || a.unit !== unit) updateAccounts.push({ id: a.id, name: r.sourcePlacement.name, unit });
      const parentId = r.sourcePlacement.parentSourceGuid ? accounts.idOf(r.sourcePlacement.parentSourceGuid) ?? null : null;
      if ((a.parentId ?? null) !== parentId || (!parentId && a.accountGroupId !== r.sourcePlacement.groupId)) {
        moves.push({ id: a.id, groupId: r.sourcePlacement.groupId, parentId });
      }
    }

    const { units, rates } = await this.prepareUnitsAndRates(ds, plan);
    const writes = transactions.length + deleteTransactionIds.length + accounts.created.length + updateAccounts.length
      + units.length + rates.length;
    if (writes) {
      await ds.bulkImport({ units, accounts: accounts.created, transactions, entries, rates, deleteTransactionIds, updateAccounts });
    }
    // Moves, parents before children: a nested account takes its parent's group, so move the parent first.
    for (const m of moves) {
      const groupId = m.parentId ? (await ds.getAccount(m.parentId))?.accountGroupId ?? m.groupId : m.groupId;
      await ds.moveAccountSubtree(m.id, groupId, m.parentId);
    }

    // Orphan accounts: in the entity but not in the source (or created in Bonum), once nothing that stays refers
    // to them: no kept or newly written entry, and no remaining child account.
    const sourceAccountIds = new Set([...accounts.guidToId.values()]);
    const referenced = new Set<string>(entries.map((e) => e.accountId));
    for (const t of kept) for (const e of storedEntries.get(t.id) ?? []) referenced.add(e.accountId);
    const remaining = await ds.getAccounts(entityId);
    const orphans = new Set(remaining.filter((a) => !sourceAccountIds.has(a.id) && !referenced.has(a.id)).map((a) => a.id));
    let accountsDeleted = 0;
    // Children first: delete every orphan with no remaining child account, and repeat until none is left that can go.
    for (let progress = true; progress;) {
      progress = false;
      for (const id of [...orphans]) {
        if (remaining.some((c) => c.parentId === id)) continue;
        await ds.deleteAccount(id);
        orphans.delete(id);
        remaining.splice(remaining.findIndex((a) => a.id === id), 1);
        accountsDeleted++;
        progress = true;
      }
    }

    log.data.info(`[Import] Mirror: +${created} ~${updated} -${deleted} txns (${unchanged} unchanged, ${incomplete} for review); `
      + `+${accounts.created.length} ~${updateAccounts.length + moves.length} -${accountsDeleted} accounts`);
    return {
      entityId, accountsCreated: accounts.created.length, accountsMatched: accounts.matched, accountsSkipped: accounts.skipped,
      transactionsImported: created, transactionsDuplicate: unchanged, transactionsReview: [], errors: [],
      incomplete, transactionsUpdated: updated, transactionsDeleted: deleted,
      accountsUpdated: updateAccounts.length + moves.length, accountsDeleted,
    };
  }

  /**
   * Convenience wrapper (used by the current screen until the preview UI lands in M3):
   * create/get the entity, plan the merge, and write the New transactions.
   */
  async importBooks(parsed: ParsedBooks, options: ImportOptions): Promise<ImportResult> {
    const entityId = await this.createOrGetEntity(options, parsed);
    const plan = await this.buildMergePlan(parsed, entityId);
    const toWrite = plan.transactions.filter((t) => t.disposition === 'new');
    return this.executeMerge(plan, toWrite);
  }
}

/**
 * One source transaction as the rows Bonum stores, under `txnId` (fresh for a new transaction, the stored id when
 * a mirror replaces one). Null when an entry's account isn't mapped. Merge and mirror both build rows here, so a
 * mirror's "has it changed?" compares exactly what a merge would write.
 */
export function buildTxnRows(
  t: PreviewTransaction, txnId: string, entityId: string, accountIdOf: (sourceGuid: string) => string | undefined,
  ts: string, createdAt: string = ts,
): { txn: Transaction; entries: Entry[] } | null {
  const mapped = t.entries.map((e) => ({ e, accountId: accountIdOf(e.accountGuid) }));
  if (mapped.some((m) => !m.accountId)) return null;
  return {
    txn: {
      id: txnId, entityId, date: t.date, memo: t.description, reference: t.reference,
      valueUnit: t.valueUnit, sourceId: t.sourceGuid, createdAt, updatedAt: ts,
    },
    entries: mapped.map(({ e, accountId }) => ({
      id: crypto.randomUUID(), transactionId: txnId, accountId: accountId!, amount: e.amount,
      // `value` is stored only where it differs from `amount` — i.e. where the account's unit is not the
      // reckoning unit. Single-unit books leave the column null throughout.
      value: t.valueUnit && e.value !== e.amount ? e.value : undefined,
      note: e.note, sourceId: e.sourceGuid,
      sourceReconcileState: e.reconcileState, sourceReconcileDate: e.reconcileDate,
    })),
  };
}

/** Whether stored rows already say what `rows` would write (ids and timestamps aside). */
function sameTxn(rows: { txn: Transaction; entries: Entry[] }, stored: Transaction, storedEntries: Entry[]): boolean {
  const s = (v: unknown) => (v === undefined || v === null ? '' : String(v));
  const txnKey = (t: Transaction) => [t.date, s(t.memo), s(t.reference), s(t.valueUnit)].join('\u0001');
  const entryKey = (e: Entry) => [s(e.sourceId), e.accountId, e.amount, s(e.value), s(e.note),
    s(e.sourceReconcileState), s(e.sourceReconcileDate)].join('\u0001');
  if (txnKey(rows.txn) !== txnKey(stored) || rows.entries.length !== storedEntries.length) return false;
  const a = rows.entries.map(entryKey).sort(), b = storedEntries.map(entryKey).sort();
  return a.every((k, i) => k === b[i]);
}

/** Order accounts so each parent precedes its children (satisfies the account.parent_id FK on insert). */
export function topoSortByParent(accounts: Account[]): Account[] {
  const byId = new Map(accounts.map((a) => [a.id, a]));
  const out: Account[] = [];
  const seen = new Set<string>();
  const visit = (a: Account) => {
    if (seen.has(a.id)) return;
    seen.add(a.id);
    if (a.parentId && byId.has(a.parentId)) visit(byId.get(a.parentId)!);
    out.push(a);
  };
  for (const a of accounts) visit(a);
  return out;
}

/**
 * Single-path invariant: a nested account must live in its parent account's group (enforced by the
 * composite FK fk_account_parent). Given accounts in topo order (parents first), force each child into
 * its parent's group. `seedGroups` supplies groups for parents outside the set (e.g. pre-existing
 * matched accounts when merging into an entity). Mutates in place.
 */
export function normalizeAccountGroupsToParent(accounts: Account[], seedGroups?: Map<string, string>): void {
  const groupById = new Map<string, string>(seedGroups);
  for (const a of accounts) {
    if (a.parentId) {
      const parentGroup = groupById.get(a.parentId);
      if (parentGroup) a.accountGroupId = parentGroup;
    }
    groupById.set(a.id, a.accountGroupId);
  }
}

