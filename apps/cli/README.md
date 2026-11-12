# bonum (CLI)

Bonum's command-line client: keep Bonum in step with GnuCash, run SQL and reports, take backups. The contract
is [design/specs/cli/commands.md](../../design/specs/cli/commands.md); the structure is
[docs/app-family.md](../../docs/app-family.md).

```sh
yarn install                        # at the repo root (the CLI is a workspace member)
yarn cli --help                     # builds the core and the CLI, then runs it
node apps/cli/dist/bonum.js …       # once built

bonum init                          # ~/.bonum/default/ (or $BONUM_HOME, --home, --profile)
$EDITOR ~/.bonum/default/books.yaml # list your GnuCash files, one entity each
bonum sync                          # cron-friendly: idempotent, exit 3 when something needs review
bonum report balance-sheet --entity Kyle --as-of 2025-12-31
bonum --csv sql -f monthly-utilities.sql > utilities.csv
bonum backup --keep 30
```

Tests: `yarn workspace bonum-cli test` (builds, then runs the built command against a temporary home).
