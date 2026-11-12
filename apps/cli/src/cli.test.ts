// The built `bonum` command end to end, on a throwaway profile home and a small GnuCash book: init, sync,
// idempotent re-sync, reports, SQL, pause, and the exit codes scripts depend on. Run `yarn build` first.
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { GNUCASH_SAMPLE_XML } from '../../../packages/core/src/testing/gnucash-sample.js';

const BIN = fileURLToPath(new URL('../dist/bonum.js', import.meta.url));
let home: string;

const bonum = (...args: string[]) => {
  const r = spawnSync(process.execPath, [BIN, ...args], { env: { ...process.env, BONUM_HOME: home }, encoding: 'utf8' });
  return { code: r.status, out: r.stdout, err: r.stderr };
};
const jsonLines = (s: string) => s.trim().split('\n').filter(Boolean).map((l) => JSON.parse(l) as Record<string, unknown>);

describe('bonum (built CLI)', () => {
  beforeAll(() => {
    home = mkdtempSync(join(tmpdir(), 'bonum-cli-test-'));
    writeFileSync(join(home, 'sample.gnucash'), GNUCASH_SAMPLE_XML);
  });
  afterAll(() => rmSync(home, { recursive: true, force: true }));

  it('creates a profile, and refuses to create it twice', () => {
    expect(bonum('init').code).toBe(0);
    expect(bonum('init').code).toBe(1);
    writeFileSync(join(home, 'default', 'books.yaml'), `books:\n  - file: ${join(home, 'sample.gnucash')}\n    entity: Sample\n`);
  });

  it('syncs a book, then writes nothing for the unchanged file', () => {
    const first = bonum('--json', 'sync');
    expect(first.code).toBe(0);
    expect(jsonLines(first.out)[0]).toMatchObject({ book: 'Sample', created: 1, unchanged: 0, incomplete: 0 });
    const second = bonum('--json', 'sync');
    expect(jsonLines(second.out)[0]).toMatchObject({ created: 0, unchanged: 1 });
  });

  it('reports the books, answers SQL, and keeps stdout to data', () => {
    const bs = jsonLines(bonum('--json', 'report', 'balance-sheet', '--entity', 'Sample').out);
    expect(bs).toContainEqual({ type: 'ASSET', account: expect.stringContaining('Checking'), unit: 'USD', balance: '-500.00' });
    // The balance sheet values holdings at cost (in the reckoning unit); `accounts` shows the native quantity.
    expect(bs).toContainEqual({ type: 'ASSET', account: expect.stringContaining('Viper'), unit: 'USD', balance: '500.00' });
    expect(bonum('accounts', 'Sample').out).toMatch(/Assets : Viper\tASSET\tNYSE:VPER\t175211\.0000/);
    expect(bonum('sql', 'select count(*) n from txn').out).toBe('1\n');
    const tsv = bonum('--header', 'entities');
    expect(tsv.out.split('\n')[0]).toBe('row\tid\tname\tbaseUnit\taccounts\ttransactions\tlastEntryDate');
    expect(tsv.err).toBe('');
  });

  it('skips a paused book until it is resumed', () => {
    expect(bonum('pause', 'Sample').code).toBe(0);
    expect(bonum('--json', 'sync').out).toBe('');
    expect(bonum('resume').code).toBe(0);
    expect(jsonLines(bonum('--json', 'sync').out)).toHaveLength(1);
  });

  it('uses the documented exit codes', () => {
    expect(bonum('report', 'balance-sheet', '--entity', 'Nobody').code).toBe(4);
    expect(bonum('sync', 'NotABook').code).toBe(4);
    expect(bonum('s').code).toBe(2); // ambiguous: status, sync, sources, sql
    expect(bonum('--bogus').code).toBe(2);
    expect(bonum('--profile', 'missing', 'entities').code).toBe(1);
  });
});
