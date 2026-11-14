// Argument handling and dispatch. Global options come before the command (design/specs/cli/commands.md).
import { readFileSync } from 'node:fs';
import { COMMANDS } from './commands.js';
import { CliError, EXIT } from './errors.js';
import { configureLogging } from './host.js';
import { Profile } from './profile.js';
import { forwardToServer } from './serve.js';
import type { Books } from './host.js';
import { writeOut, writeErr, type Format } from './output.js';

const HELP = `bonum — Bonum's command-line client

usage: bonum [global options] <command> [args]

global options:
  -p, --profile <name>   profile to use (default "default")
  --home <dir>           where profiles live (default $BONUM_HOME, else ~/.bonum)
  --json | --csv         output format (default: tab-separated)
  --header               print a header line (tab-separated output)
  --wait <seconds>       strand profiles: how long to wait for the node and books (default 30)
  -v, --verbose          engine log lines on stderr
  -h, --help · --version

commands:
${Object.values(COMMANDS).map((c) => `  ${c.help}`).join('\n')}
`;

/** Commands that open the profile's books or node: handed to a running `bonum serve` of that profile, if there is one. */
const SERVED = new Set(['status', 'entities', 'accounts', 'sync', 'import', 'sql', 'report', 'export', 'backup', 'restore',
  'devices', 'owner-keys', 'invite-device']);

/** `served`: the books of the `bonum serve` running this command for another process. */
export async function main(argv: string[], served?: Books): Promise<number> {
  const opts: { profile?: string; home?: string; format: Format; header: boolean; verbose: boolean; wait: number } =
    { format: 'tsv', header: false, verbose: false, wait: 30 };
  let i = 0;
  const value = (flag: string) => {
    const v = argv[++i];
    if (v === undefined || v.startsWith('-')) throw new CliError(EXIT.usage, `${flag} needs a value`);
    return v;
  };
  for (; i < argv.length && argv[i].startsWith('-'); i++) {
    const a = argv[i];
    if (a === '-p' || a === '--profile') opts.profile = value(a);
    else if (a === '--home') opts.home = value(a);
    else if (a === '--wait') {
      opts.wait = Number(value(a));
      if (!(opts.wait > 0)) throw new CliError(EXIT.usage, '--wait takes a number of seconds');
    }
    else if (a === '--json') opts.format = 'json';
    else if (a === '--csv') opts.format = 'csv';
    else if (a === '--header') opts.header = true;
    else if (a === '-v' || a === '--verbose') opts.verbose = true;
    else if (a === '-h' || a === '--help') { writeOut(HELP); return EXIT.ok; }
    else if (a === '--version') {
      const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')) as { version: string };
      writeOut(`${pkg.version}\n`);
      return EXIT.ok;
    } else throw new CliError(EXIT.usage, `unknown option ${a} (bonum --help)`);
  }
  const [name, ...args] = argv.slice(i);
  if (!name) { writeOut(HELP); return EXIT.usage; }

  // A command may be shortened to any unique beginning of its name.
  const matches = Object.keys(COMMANDS).filter((c) => c === name || c.startsWith(name));
  const command = matches.includes(name) ? name : matches.length === 1 ? matches[0] : undefined;
  if (!command) {
    throw new CliError(EXIT.usage, matches.length
      ? `"${name}" is ambiguous: ${matches.join(', ')}`
      : `unknown command "${name}" (bonum --help)`);
  }

  const profile = Profile.fromOptions(opts);
  if (!served && SERVED.has(command)) {
    // A running server of this profile holds its books: hand it the command (and its global options) instead.
    const code = await forwardToServer(profile.dir, argv);
    if (code !== undefined) return code;
  }
  if (!served) configureLogging(opts.verbose);
  return COMMANDS[command].run(
    { profile, out: { format: opts.format, header: opts.header }, waitSeconds: opts.wait, books: served },
    args,
  );
}

export async function runCli(argv: string[], served?: Books): Promise<number> {
  try {
    return await main(argv, served);
  } catch (e) {
    if (e instanceof CliError) { writeErr(`bonum: ${e.message}\n`); return e.code; }
    const err = e as { code?: string; message?: string };
    if (err?.code === 'ERR_PARSE_ARGS_UNKNOWN_OPTION' || err?.code === 'ERR_PARSE_ARGS_INVALID_OPTION_VALUE' ||
        err?.code === 'ERR_PARSE_ARGS_UNEXPECTED_POSITIONAL') {
      writeErr(`bonum: ${err.message}\n`);
      return EXIT.usage;
    }
    writeErr(`bonum: ${err?.message ?? String(e)}\n`);
    if (process.env.BONUM_DEBUG) console.error(e);
    return EXIT.error;
  }
}
