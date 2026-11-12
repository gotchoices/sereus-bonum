// Re-importing unchanged books writes nothing (design/specs/domain/import.md § Merge Model & Idempotence).
// Regression: getTransactions didn't select source_id, so every re-import duplicated every transaction.
import { describe, it, expect } from 'vitest';
import { MemoryTableModule } from '@quereus/quereus';
import { createDataService, type StorePlugin } from '../engine/index.js';
import { ImportService } from './index.js';
import { gnucashSource } from './gnucash/index.js';
import { GNUCASH_SAMPLE_XML, xmldomParseXml } from '../testing/gnucash-sample.js';

const memoryStore: StorePlugin = async () => ({ vtables: [{ name: 'store', module: new MemoryTableModule() }] });

describe('ImportService.sync', () => {
  it('creates the entity on the first sync, then writes nothing for unchanged books', async () => {
    const ds = createDataService({ store: { kind: 'local', plugin: async () => memoryStore, config: {} } });
    await ds.initialize();
    const imports = new ImportService({ data: async () => ds, sources: [gnucashSource({ parseXml: xmldomParseXml })] });
    const bytes = new TextEncoder().encode(GNUCASH_SAMPLE_XML);

    const first = await imports.sync(await imports.parse('sample.gnucash', bytes), { entityName: 'Sample' });
    expect(first).toMatchObject({ created: true, transactionsImported: 1, transactionsDuplicate: 0, incomplete: 0 });
    expect((await ds.getTransactions(first.entityId))[0].sourceId).toBe('txn1');

    const second = await imports.sync(await imports.parse('sample.gnucash', bytes), { entityId: first.entityId });
    expect(second).toMatchObject({ created: false, transactionsImported: 0, transactionsDuplicate: 1 });
    expect(await ds.getTransactions(first.entityId)).toHaveLength(1);
    await ds.close();
  });
});
