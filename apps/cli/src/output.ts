// stdout carries data only: one record per line, tab-separated (or JSON lines, or CSV). Progress, warnings
// and errors go to stderr. See design/specs/cli/commands.md § Output.

import { AsyncLocalStorage } from 'node:async_hooks';

export type Format = 'tsv' | 'json' | 'csv';

/**
 * Where a command's output goes. Normally this process's stdout and stderr; while `bonum serve` runs a command handed
 * to it by another `bonum`, the client's (serve.ts), streamed back over the profile's socket.
 */
export interface Sink {
  out(text: string): void;
  err(text: string): void;
}
export const sinks = new AsyncLocalStorage<Sink>();
export const writeOut = (text: string) => { const s = sinks.getStore(); if (s) s.out(text); else process.stdout.write(text); };
export const writeErr = (text: string) => { const s = sinks.getStore(); if (s) s.err(text); else process.stderr.write(text); };

export interface OutputOptions {
  format: Format;
  /** Print a header line first (TSV; CSV always has one). */
  header: boolean;
}

export type Value = string | number | boolean | null | undefined;

const tsvField = (v: Value) =>
  v === null || v === undefined ? '' : String(v).replace(/\\/g, '\\\\').replace(/\t/g, '\\t').replace(/\r?\n/g, '\\n');
const csvField = (v: Value) => {
  const s = v === null || v === undefined ? '' : String(v);
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};

/** Print records with these columns, in this order. */
export function printRows(columns: string[], rows: Record<string, Value>[], out: OutputOptions): void {
  const lines: string[] = [];
  if (out.format === 'json') {
    for (const r of rows) lines.push(JSON.stringify(Object.fromEntries(columns.map((c) => [c, r[c] ?? null]))));
  } else if (out.format === 'csv') {
    lines.push(columns.map(csvField).join(','));
    for (const r of rows) lines.push(columns.map((c) => csvField(r[c])).join(','));
  } else {
    if (out.header) lines.push(columns.join('\t'));
    for (const r of rows) lines.push(columns.map((c) => tsvField(r[c])).join('\t'));
  }
  if (lines.length) writeOut(lines.join('\n') + '\n');
}

/** Key/value output (`status`): `key<TAB>value` lines, or one JSON object. */
export function printKeyValues(pairs: [string, Value][], out: OutputOptions): void {
  if (out.format === 'json') writeOut(JSON.stringify(Object.fromEntries(pairs)) + '\n');
  else printRows(['key', 'value'], pairs.map(([key, value]) => ({ key, value })), { ...out, format: out.format === 'csv' ? 'csv' : 'tsv' });
}

/** A line for the person running the command (stderr). */
export const note = (message: string) => writeErr(message + '\n');
