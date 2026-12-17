# bonum — command-line client

The command-line client (`apps/cli`). Story: [cli/01-gnucash-mirror](../../stories/cli/01-gnucash-mirror.md).
It is a client of the same engine as the web app: every command is one or a few data-layer operations,
so the CLI and the browser agree on balances, merges and reports by construction.

What it is for:
- **Automation:** keeping Bonum in step with GnuCash (or another program), scheduled backups,
  scheduled reports.
- **SQL:** ad-hoc queries and custom reports against the books.
- **Being an always-on member of your cadre**, so your other devices have a peer to sync with.

Day-to-day entry and review belong in the web and mobile apps.

The conventions follow Sereus Chat's `serchat` (`chat/design/specs/cli/commands.md`), so the two
tools behave alike.

## Invocation

```
bonum [global options] <command> [args]
bonum [global options] -c '<command>; <command>'
bonum [global options]                     interactive (stdin is a terminal)
```

- **One-shot by default.** A command opens the books (and, on a strand, starts the node and waits for
  it to settle, bounded by `--wait`), runs, and exits. This is what cron calls.
- **`bonum serve`** keeps the node running: the cadre's always-on member. While it runs, other
  `bonum` commands on the same profile are handed to it rather than opening the books a second time.
  A profile's storage belongs to one process at a time.

### Global options

| Option | Meaning |
|---|---|
| `-p, --profile <name>` | Profile to use (default `default`) |
| `--home <dir>` | Where profiles live (default `$BONUM_HOME`, else `~/.bonum`) |
| `--json` | JSON lines instead of tab-separated lines |
| `--csv` | CSV with a header line (data commands only) |
| `--header` | Print a column header line first (tab-separated output) |
| `--wait <seconds>` | Strand profiles: how long to wait for the node and strands before running (default 30) |
| `-v, --verbose` | Engine and network log lines to stderr |
| `-h, --help` · `--version` | |

## The profile folder

`~/.bonum/<profile>/` (mode 0700). Deleting it is a clean slate for this device, but on a strand profile
the books remain on your other devices.

| Path | What |
|---|---|
| `profile.json` | Store kind (`local` or `strand`), party and strand ids, relays, listen addresses, strand port |
| `books.yaml` | The GnuCash sync configuration (below) |
| `keys/` | Node identity and owner keys (mode 0600). Anyone holding them can act as you |
| `data/` | The books: a LevelDB database (`local`) or block storage per scope (`strand`) |
| `backups/` | Snapshots written by `backup` |
| `state.json` | Paused books and each book's last sync |
| `lock` | Present while a `bonum` process has the books open (holds its pid). A lock whose process is gone is taken over |

## Commands

### Books and status

| Command | Does |
|---|---|
| `init [--strand \| --join <invitation>]` | Create the profile. `--strand` makes it a Sereus profile: a new party with an owner key, ready to `found` books. `--join` makes this device a member of an existing party's cadre, using a device invitation from one of its devices (which must be online: `bonum serve`). A joined device is not an owner and never founds the party's books; they arrive from the cadre |
| `status` | Store kind, peer id, connected peers, strands, last sync per book |
| `entities` | `row  id  name  baseUnit  accounts  transactions  lastEntryDate` |
| `accounts <entity>` | The chart of accounts with balances |

### Sync from another program

| Command | Does |
|---|---|
| `sync [--force] [<book>…]` | Bring each configured entity in line with its source file (all books, or the ones named). Paused books are skipped |
| `pause [<book>…]` · `resume [<book>…]` | Stop or restart syncing a book (or all books) while you try things out in Bonum. `status` shows what is paused |
| `import <file> --entity <name>` | One-off merge (add-only) of a single file; creates the entity if needed |
| `sources` | The source formats this installation can read (`gnucash` today) |

Each source format is an optional module ([domain/import.md](../domain/import.md) § Purpose). The
CLI reads whichever ones are installed, and every command here works the same for each of them.

`books.yaml` lists the books to keep in step:

```yaml
books:
  - file: /home/kyle/books/Kyle.gnucash
    entity: Kyle
    source: gnucash               # optional when the extension says it
    strand: Kyle's books          # where the entity lives (strand profiles)
  - file: /home/kyle/books/Rental.gnucash
    entity: Rental Property
    mode: mirror                  # default; `merge` = add-only
```

- **Mirror is the default** ([domain/import.md](../domain/import.md) § Mirror). The entity is kept
  identical to its source: new transactions are created, changed ones updated, and orphans deleted,
  including transactions and accounts created in Bonum. Reconcile state comes from the source.
  `mode: merge` makes a book add-only.
- **Writes in Bonum to a mirrored entity are throwaway.** The next sync replaces them, with no
  safety stop. Use `pause` to keep them while you test.
- A book's transaction changes are written all-or-nothing; account moves and removals follow, and an
  interrupted sync is finished by the next one. An unchanged file writes nothing.
- Per book it prints `book  entity  created  updated  deleted  unchanged  incomplete  ms  status`, where
  `status` is `synced` or `unchanged`.
- **An unchanged file is skipped.** The file's SHA-256 is recorded with each sync. When the bytes, the mode
  and the target entity are all the same as last time, the book is reported `unchanged` without being read
  (milliseconds instead of seconds). So a Bonum-side test write in a mirrored entity survives until the file
  next changes. `--force` does a full pass regardless.
- **Incomplete** transactions (an unresolved account, for example) are not guessed at. They are counted,
  left unwritten, and finished later in the web app's import review. Exit code 3 says some were left.
- Accounts are resolved automatically, as the web import does: by stored source identity, then by name,
  else created under the group the source's account type maps to. Later syncs find them by identity.
- A GnuCash file that is locked (GnuCash has it open) is read anyway. A file mid-save is detected
  and retried.

### SQL and reports

| Command | Does |
|---|---|
| `sql '<query>'` · `sql -f <file>` | Run SQL against the books. Results print in the chosen output format. A file may hold several statements; each `select` prints its rows |
| `report balance-sheet --entity <name> [--as-of <date>]` | The same figures the web app shows |
| `report income --entity <name> --from <date> --to <date>` | Income statement for the range |

The SQL is the engine's own schema ([domain/schema.md](../domain/schema.md)). Writes through `sql` are
allowed, but they bypass the app's rules (balanced entries, closed periods), so use them with care.

### Backup and restore

| Command | Does |
|---|---|
| `export <entity> [<file>]` | Write the entity in the native-books format ([domain/import.md](../domain/import.md) § Native Books) |
| `backup [--keep <n>]` | Snapshot every entity into `backups/<timestamp>/`, keeping the newest *n* (default 30) |
| `restore <file> [--entity <name>]` | Restore a native-books file as a new entity |

A replica on another device is not a backup. A delete or a bad merge replicates everywhere, while a
snapshot doesn't change.

### Cadre and strands (strand profiles)

| Command | Does |
|---|---|
| `found <name>` | Found a strand for these books, seeded with the base catalog. An explicit act, done once |
| `devices` | Your cadre's machines: `row  peerId  self  trusted  kind  lastSeen`, kind `always-on` or `device` (`trusted` is blank for this device itself) |
| `invite-device [--uses <n>] [--hours <h>]` | Print a device invitation (one use, 24 hours by default) for another of your devices to join your cadre. This device must be reachable (`listen` or a relay), and online when it is redeemed |
| `owner-keys` | List the party's owner keys: `row  key  label  heldHere  trusted`. Later: `export` / `import` |
| `listen [<multiaddr>… \| none] [--strand-port <n> \| none]` | Where this device accepts connections, e.g. `/ip4/0.0.0.0/tcp/4002/ws`. Without one, other devices reach it only through a relay. `--strand-port`: the one WebSocket port the books' strand nodes listen on (needs a `/ws` listen address), so a firewall or router can open it; without it each strand picks a port, remembered across restarts. Prints `kind  address` rows (`listen`, `strandPort`). Takes effect at the node's next start |
| `relays [add <addr> \| remove <addr>]` | The relays this node uses to be reachable |
| `serve` | Keep this device online for the cadre until interrupted, as an always-on member (other devices list it as Always-on). While it runs, the profile's other commands are handed to it over a socket (one at a time, in the caller's working directory) |
| `service [--system] [--user <name>]` | Print a systemd template unit, `bonum@.service`: one instance per profile (`bonum@home`), user-level or system-level. Steps: [docs/deploy-linux.md](../../../docs/deploy-linux.md) | Later: other commands handed to it while it runs, and a systemd unit (`bonum service`) |

Sharing books with other people (strand invitations, members) arrives with the web app's sharing
screens. See [domain/interfaces.md](../domain/interfaces.md) § Devices and members.

## Output

- **stdout is data only.** Progress, warnings and errors go to stderr, so `bonum sql … > out.tsv` is
  clean.
- One record per line, tab-separated, in the documented column order. Inside a field, tab is `\t`,
  newline `\n` and backslash `\\`.
- Amounts print as decimal numbers in the account's unit (`1234.56`), never as display strings.
- Dates are ISO 8601 (`2026-11-11`); timestamps are UTC (`2026-11-11T18:20:11Z`).

### Exit codes

| Code | Meaning |
|---|---|
| 0 | Success |
| 1 | Error (message on stderr) |
| 2 | Usage error |
| 3 | Done, with items left for review (sync: incomplete transactions) |
| 4 | Unknown or ambiguous name (candidates listed) |
| 5 | Books unavailable (profile locked by another process, strand not reachable within `--wait`) |

## Acceptance criteria

- [ ] `bonum sync` on cron keeps every mirrored entity identical to its GnuCash file, including edits
      and deletions. Re-running it with unchanged files writes nothing.
- [ ] After a sync, the web app shows the same balances as `bonum report balance-sheet`.
- [ ] `bonum sql` returns the same rows the web app's data layer reads.
- [ ] A strand profile founded by the CLI can admit a browser as another device of the same cadre,
      and the browser then sees the CLI's books.
- [ ] `bonum backup` snapshots can be restored with `bonum restore` or the web app's native import.
