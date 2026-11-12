// A small GnuCash book for tests: namespaced fields, two commodities, a multi-unit transaction, a price.
// The <cmdty:id> inside <trn:currency> precedes the transaction's own <trn:id>: the trap the parser avoids.
import { DOMParser } from '@xmldom/xmldom';
import type { XmlElement } from '../import/gnucash/parser.js';

export const GNUCASH_SAMPLE_XML = `<?xml version="1.0" encoding="utf-8" ?>
<gnc-v2 xmlns:gnc="http://www.gnucash.org/XML/gnc" xmlns:act="http://www.gnucash.org/XML/act"
  xmlns:cmdty="http://www.gnucash.org/XML/cmdty" xmlns:split="http://www.gnucash.org/XML/split"
  xmlns:trn="http://www.gnucash.org/XML/trn" xmlns:ts="http://www.gnucash.org/XML/ts"
  xmlns:price="http://www.gnucash.org/XML/price">
<gnc:book version="2.0.0">
  <gnc:commodity version="2.0.0"><cmdty:space>CURRENCY</cmdty:space><cmdty:id>USD</cmdty:id><cmdty:fraction>100</cmdty:fraction></gnc:commodity>
  <gnc:commodity version="2.0.0"><cmdty:space>NYSE</cmdty:space><cmdty:id>VPER</cmdty:id><cmdty:name>Viper Fund</cmdty:name><cmdty:fraction>10000</cmdty:fraction></gnc:commodity>
  <gnc:pricedb version="1">
    <price><price:commodity><cmdty:space>NYSE</cmdty:space><cmdty:id>VPER</cmdty:id></price:commodity>
      <price:currency><cmdty:space>CURRENCY</cmdty:space><cmdty:id>USD</cmdty:id></price:currency>
      <price:time><ts:date>2024-02-01 10:59:00 +0000</ts:date></price:time>
      <price:source>user:price</price:source><price:value>132/10000</price:value></price>
  </gnc:pricedb>
  <gnc:account version="2.0.0"><act:name>Root Account</act:name><act:id type="guid">root</act:id><act:type>ROOT</act:type></gnc:account>
  <gnc:account version="2.0.0"><act:name>Checking</act:name><act:id type="guid">chk</act:id><act:type>BANK</act:type>
    <act:commodity><cmdty:space>CURRENCY</cmdty:space><cmdty:id>USD</cmdty:id></act:commodity><act:parent type="guid">root</act:parent></gnc:account>
  <gnc:account version="2.0.0"><act:name>Viper</act:name><act:id type="guid">vpr</act:id><act:type>STOCK</act:type>
    <act:commodity><cmdty:space>NYSE</cmdty:space><cmdty:id>VPER</cmdty:id></act:commodity><act:parent type="guid">root</act:parent></gnc:account>
  <gnc:transaction version="2.0.0">
    <trn:currency><cmdty:space>CURRENCY</cmdty:space><cmdty:id>USD</cmdty:id></trn:currency>
    <trn:id type="guid">txn1</trn:id>
    <trn:date-posted><ts:date>2024-01-15 10:59:00 +0000</ts:date></trn:date-posted>
    <trn:description>Buy Viper</trn:description><trn:num>1001</trn:num>
    <trn:splits>
      <trn:split><split:id type="guid">s1</split:id><split:memo>shares</split:memo><split:value>50000/100</split:value><split:quantity>1752110000/10000</split:quantity><split:account type="guid">vpr</split:account></trn:split>
      <trn:split><split:id type="guid">s2</split:id><split:value>-50000/100</split:value><split:quantity>-50000/100</split:quantity><split:account type="guid">chk</split:account></trn:split>
    </trn:splits>
  </gnc:transaction>
</gnc:book>
</gnc-v2>`;

/** @xmldom/xmldom as a ParseXml, as the CLI uses it. */
export const xmldomParseXml = (text: string) =>
  new DOMParser().parseFromString(text, 'text/xml').documentElement as unknown as XmlElement;
