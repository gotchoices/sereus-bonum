// `bonum serve` takes commands from other `bonum` processes over a Unix socket, so a running server (the cadre's
// always-on member, under systemd) and a cron `bonum sync` or an ad-hoc `bonum sql` share one open set of books instead
// of fighting over the profile's lock. See design/specs/cli/commands.md § Invocation.
//
// Protocol: the client sends one JSON line { argv, cwd }; the server runs the command with its open books, one command
// at a time, in the client's working directory, and streams back JSON lines { out } / { err }, then { exit }.
import { createServer, createConnection, type Server, type Socket } from 'node:net';
import { createHash } from 'node:crypto';
import { existsSync, unlinkSync, chmodSync } from 'node:fs';
import { join } from 'node:path';
import { userInfo } from 'node:os';
import { sinks } from './output.js';
import type { Books } from './host.js';

/** Under the usual Unix socket path limit (104 bytes on macOS, 108 on Linux), with room to spare. */
const MAX_SOCKET_PATH = 100;

/** The profile's socket: in its folder when that path is short enough, else a short per-user path named for it. */
export function socketPath(profileDir: string): string {
  const inProfile = join(profileDir, 'serve.sock');
  if (Buffer.byteLength(inProfile) <= MAX_SOCKET_PATH) return inProfile;
  const id = createHash('sha256').update(profileDir).digest('hex').slice(0, 16);
  return join('/tmp', `bonum-${userInfo().uid}-${id}.sock`);
}

export type RunCommand = (argv: string[], books: Books) => Promise<number>;

/** Accept commands until closed. Requests run one at a time, so they never interleave on the books. */
export function listenForCommands(profileDir: string, books: Books, run: RunCommand): Promise<Server> {
  const path = socketPath(profileDir);
  if (existsSync(path)) unlinkSync(path); // stale: we hold the profile lock, so no other server owns it
  let queue: Promise<unknown> = Promise.resolve();
  const server = createServer((socket) => {
    let buffered = '';
    socket.setEncoding('utf8');
    socket.on('data', (chunk: string) => {
      buffered += chunk;
      const nl = buffered.indexOf('\n');
      if (nl < 0) return;
      const request = buffered.slice(0, nl);
      buffered = '';
      queue = queue.then(() => serveOne(socket, request, books, run)).catch(() => undefined);
    });
    socket.on('error', () => undefined); // a client that went away; its command still finishes
  });
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(path, () => {
      chmodSync(path, 0o600); // only this user may hand the server commands
      resolve(server);
    });
  });
}

async function serveOne(socket: Socket, request: string, books: Books, run: RunCommand): Promise<void> {
  const send = (msg: object) => { if (!socket.destroyed) socket.write(JSON.stringify(msg) + '\n'); };
  let code = 1;
  const home = process.cwd();
  try {
    const { argv, cwd } = JSON.parse(request) as { argv: string[]; cwd: string };
    process.chdir(cwd); // the client's relative paths (import, export, sql -f) mean what they meant there
    code = await sinks.run({ out: (text) => send({ out: text }), err: (text) => send({ err: text }) }, () => run(argv, books));
  } catch (e) {
    send({ err: `bonum serve: ${(e as Error).message}\n` });
  } finally {
    process.chdir(home);
    send({ exit: code });
    socket.end();
  }
}

/**
 * Hand `argv` to the profile's running server, if there is one. Returns its exit code, or `undefined` when no server is
 * listening (no socket, or a stale one), so the caller runs the command itself.
 */
export function forwardToServer(profileDir: string, argv: string[]): Promise<number | undefined> {
  const path = socketPath(profileDir);
  if (!existsSync(path)) return Promise.resolve(undefined);
  return new Promise((resolve) => {
    const socket = createConnection(path);
    let connected = false, buffered = '', exit: number | undefined;
    socket.setEncoding('utf8');
    socket.on('connect', () => {
      connected = true;
      socket.write(JSON.stringify({ argv, cwd: process.cwd() }) + '\n');
    });
    socket.on('data', (chunk: string) => {
      buffered += chunk;
      for (let nl = buffered.indexOf('\n'); nl >= 0; nl = buffered.indexOf('\n')) {
        const msg = JSON.parse(buffered.slice(0, nl)) as { out?: string; err?: string; exit?: number };
        buffered = buffered.slice(nl + 1);
        if (msg.out !== undefined) process.stdout.write(msg.out);
        if (msg.err !== undefined) process.stderr.write(msg.err);
        if (msg.exit !== undefined) exit = msg.exit;
      }
    });
    socket.on('error', () => { if (!connected) resolve(undefined); }); // ENOENT/ECONNREFUSED: no server
    socket.on('close', () => { if (connected) resolve(exit ?? 1); });
  });
}
