// The GnuCash source module: reads a `.gnucash` XML file (plain or gzipped) into ParsedBooks.
// Optional: an app includes it by passing it to the ImportService (design/specs/domain/import.md § Purpose).
import { ungzip } from 'pako';
import type { ImportSource } from '../types.js';
import { parseGnuCashXML, type ParseXml } from './parser.js';

export { parseGnuCashXML, unitCodeFor, rationalToSmallestUnit, mapGnuCashType } from './parser.js';
export type { ParseXml, XmlElement, XmlNode } from './parser.js';

export interface GnuCashSourceOptions {
  /** The host's XML parser: a browser's DOMParser, or @xmldom/xmldom in Node. */
  parseXml: ParseXml;
}

export function gnucashSource(options: GnuCashSourceOptions): ImportSource {
  return {
    id: 'gnucash',
    name: 'GnuCash',
    extensions: ['.gnucash'],
    async parse(bytes) {
      // GnuCash saves XML gzipped by default; an uncompressed save is plain XML.
      const isGzipped = bytes[0] === 0x1f && bytes[1] === 0x8b;
      const text = new TextDecoder('utf-8').decode(isGzipped ? ungzip(bytes) : bytes);
      return parseGnuCashXML(text, options.parseXml);
    },
  };
}
