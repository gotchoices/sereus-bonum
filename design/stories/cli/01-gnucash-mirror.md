# User Story: Running Bonum Alongside GnuCash

## Story Overview
As a GnuCash user moving to Bonum, I want Bonum to keep an up-to-date copy of all my GnuCash books on
its own, so I can run the two side by side, compare and reconcile, and switch over once Bonum has
earned my trust.

Context: Kyle keeps 6–8 GnuCash books on his Linux box. The `bonum` command runs there under cron and
is a member of his Sereus cadre; his browser is another device in the same cadre. Command contract:
[specs/cli/commands.md](../../specs/cli/commands.md).

## Sequence
1. On the Linux box Kyle runs `bonum init --strand`, then `bonum found "Kyle's books"`. The CLI now
   holds his owner key and the books' strand.
2. He lists his GnuCash files in `books.yaml`, one entity each, and runs `bonum sync`. The first sync of
   his main book stops on a few accounts it can't place, so he maps them once in the web app's import
   review. From then on the mapping is remembered.
3. He runs `bonum invite-device` and opens the invitation in his browser's Bonum (Settings → Sereus).
   The browser joins his cadre and shows the same entities and balances.
4. He adds `bonum sync` and `bonum backup` to cron, and runs `bonum serve` under systemd so his
   browser always has a peer.
5. Each evening's GnuCash work, including edits and deletions, appears in Bonum by morning. He
   reconciles the month's statements in Bonum and compares the result with GnuCash's.
6. For a custom question, "what did utilities cost per month over five years", he runs `bonum sql -f
   utilities.sql --csv > utilities.csv`.

Alternative Path A: A transaction needs review
2.1. A GnuCash transaction uses an account Bonum can't resolve. `bonum sync` writes everything else,
     reports one incomplete transaction, and exits with code 3. Kyle finishes it in the web app.

Alternative Path B: Recovering from a bad merge
5.1. A sync goes wrong and the bad data replicates to the browser. Kyle restores last night's snapshot
     with `bonum restore` instead.

Alternative Path C: An edit in GnuCash touches a reconciled entry
5.2. Kyle fixes a typo'd amount in GnuCash on a transaction he already reconciled in Bonum. The next sync
     updates it, un-reconciles that entry and reports it, so he reviews that statement again.

## Acceptance Criteria
- [ ] All configured books stay current without manual imports.
- [ ] The browser and the CLI show identical balances for every entity.
- [ ] Unresolvable source data is never guessed at; it is left for review and reported.
- [ ] Ad-hoc SQL results can be exported for spreadsheets.
- [ ] Nightly snapshots are restorable.

## Variants
- **happy:** All books sync cleanly each night; the browser sees the changes within a minute of opening.
- **empty:** A fresh profile with no `books.yaml`: `bonum sync` explains how to add a book.
- **error:** The strand can't be reached (the network is down): the sync commits locally and reaches
  the browser when it reconnects; `status` shows it pending.

## Notes
- Mirrored books are GnuCash-authoritative: changes and deletions flow through, and edits made in Bonum
  to a mirrored entity are overwritten ([domain/import.md](../../specs/domain/import.md) § Mirror).
