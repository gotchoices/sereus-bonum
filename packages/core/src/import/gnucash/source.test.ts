// The GnuCash source module end to end in Node: gzip detection, a non-browser XML parser (@xmldom/xmldom,
// as the CLI uses), namespaced fields, multi-unit splits and the price database.
import { describe, it, expect } from 'vitest';
import { gzip } from 'pako';
import { gnucashSource } from './index.js';
import { GNUCASH_SAMPLE_XML as XML, xmldomParseXml as parseXml } from '../../testing/gnucash-sample.js';



const source = gnucashSource({ parseXml });
const bytes = (s: string) => new TextEncoder().encode(s);

describe('gnucashSource (Node, xmldom)', () => {
  it('reads a gzipped file the same as a plain one', async () => {
    const plain = await source.parse(bytes(XML));
    expect(await source.parse(gzip(XML))).toEqual(plain);
  });

  it('maps accounts, multi-unit splits, commodities and prices', async () => {
    const books = await source.parse(bytes(XML));
    expect(books.sourceName).toBe('GnuCash');

    expect(books.accounts.map((a) => [a.guid, a.accountType, a.unitCode])).toEqual([
      ['root', null, undefined],
      ['chk', 'ASSET', 'USD'],
      ['vpr', 'ASSET', 'NYSE:VPER'],
    ]);

    const [txn] = books.transactions;
    // The <cmdty:id> inside <trn:currency> comes first in the file; the transaction's own id must still win.
    expect(txn).toMatchObject({ guid: 'txn1', date: '2024-01-15', description: 'Buy Viper', reference: '1001', valueUnit: 'USD' });
    expect(txn.entries).toEqual([
      // amount in the account's unit (shares at 1/10000), value in the transaction's currency (cents)
      { guid: 's1', accountGuid: 'vpr', amount: 1752110000, value: 50000, memo: 'shares' },
      { guid: 's2', accountGuid: 'chk', amount: -50000, value: -50000, memo: undefined },
    ]);

    expect(books.commodities.find((c) => c.id === 'NYSE:VPER')).toMatchObject({ name: 'Viper Fund', displayDivisor: 10000, isCurrency: false });
    expect(books.rates).toEqual([
      { date: '2024-02-01', unitA: 'NYSE:VPER', unitB: 'USD', numerator: 132, denominator: 10000, source: 'user:price' },
    ]);
  });
});
