// Two devices of one cadre, on this machine, through the built `bonum`: A founds books, syncs a book and serves; B joins
// by device invitation, reads A's books by replication, writes its own; A then reads B's write. Slow (minutes: real
// cadre nodes, owner genesis, strand attach), so opt-in: BONUM_STRAND_TEST=1 yarn workspace bonum-cli test
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createServer, type AddressInfo } from 'node:net';
import { GNUCASH_SAMPLE_XML } from '../../../packages/core/src/testing/gnucash-sample.js';

const BIN = fileURLToPath(new URL('../dist/bonum.js', import.meta.url));
let home: string;
let serving: ChildProcess | undefined;

const bonum = (profile: string, ...args: string[]) => {
  const r = spawnSync(process.execPath, [BIN, '-p', profile, '--wait', '120', ...args], { env: { ...process.env, BONUM_HOME: home }, encoding: 'utf8' });
  return { code: r.status, out: r.stdout, err: r.stderr };
};
const names = (out: string) => out.trim().split('\n').filter(Boolean).map((l) => (JSON.parse(l) as { name: string }).name).sort();
const freePort = () => new Promise<number>((resolve) => {
  const srv = createServer().listen(0, '127.0.0.1', () => { const { port } = srv.address() as AddressInfo; srv.close(() => resolve(port)); });
});

describe.skipIf(!process.env.BONUM_STRAND_TEST)('two devices of one cadre (built CLI, real nodes)', { timeout: 900_000 }, () => {
  beforeAll(() => {
    home = mkdtempSync(join(tmpdir(), 'bonum-strand-test-'));
    writeFileSync(join(home, 'sample.gnucash'), GNUCASH_SAMPLE_XML);
  });
  afterAll(() => {
    serving?.kill('SIGINT');
    rmSync(home, { recursive: true, force: true });
  });

  it('founds books on A, joins B by invitation, replicates both ways, and hands B the owner key', async () => {
    expect(bonum('a', 'init', '--strand').code).toBe(0);
    expect(bonum('a', 'listen', `/ip4/127.0.0.1/tcp/${await freePort()}/ws`).code).toBe(0);
    expect(bonum('a', 'found', 'Shared books').code).toBe(0);
    writeFileSync(join(home, 'a', 'books.yaml'), `books:\n  - file: ${join(home, 'sample.gnucash')}\n    entity: From A\n`);
    expect(bonum('a', 'sync').code).toBe(0);

    const exported = bonum('a', 'owner-keys', 'export', '--passphrase', 'correct horse');
    expect(exported.code).toBe(0);
    const ownerKey = exported.out.split('\n').find((l) => l.startsWith('ownerKey\t'))!.split('\t')[1];

    serving = spawn(process.execPath, [BIN, '-p', 'a', 'serve'], { env: { ...process.env, BONUM_HOME: home } });
    await new Promise<void>((resolve, reject) => {
      serving!.stderr!.on('data', (d: Buffer) => { if (/serving profile/.test(String(d))) resolve(); });
      serving!.on('exit', (code) => reject(new Error(`serve exited ${code}`)));
    });

    // While A serves, its other commands are handed to it (a cron sync, minting an invitation) instead of failing on
    // the profile's lock.
    expect(bonum('a', '--json', 'sync').out).toMatch(/"status":"unchanged"/);
    const invite = bonum('a', 'invite-device');
    expect(invite.code).toBe(0);
    const invitation = invite.out.split('\n').find((l) => l.startsWith('invitation\t'))!.split('\t')[1];

    expect(bonum('b', 'init', '--join', invitation).code).toBe(0);
    expect(names(bonum('b', '--json', 'entities').out)).toEqual(['From A']);

    // A member becomes an owner by importing the owner key A exported (locked with a passphrase).
    expect(bonum('b', 'owner-keys', 'import', ownerKey, '--passphrase', 'wrong').code).not.toBe(0);
    const imported = bonum('b', 'owner-keys', 'import', ownerKey, '--passphrase', 'correct horse');
    expect(imported.out).toMatch(/wired\tyes/);
    expect(bonum('b', '--json', 'owner-keys').out).toMatch(/"heldHere":"yes"/);
    expect(bonum('b', 'import', join(home, 'sample.gnucash'), '--entity', 'From B').code).toBe(0);

    const stopped = new Promise((resolve) => serving!.once('exit', resolve));
    serving.kill('SIGINT');
    await stopped;
    serving = undefined;
    expect(names(bonum('a', '--json', 'entities').out)).toEqual(['From A', 'From B']);
  });
});
