# Sereus Stack Findings

Issues met while building Bonum's app family on the Sereus stack (cadre-core, Optimystic, Quereus
plugins and tools). This is the companion to [quereus-workarounds.md](./quereus-workarounds.md), which
covers query-engine performance. The process is in [app-family.md § When the stack blocks us](./app-family.md#when-the-stack-blocks-us).

Each entry records the symptom, the repro (`test/stack/…`), the diagnosis, the upstream link, and what
Bonum does meanwhile. **Nothing is posted upstream without Kyle's approval.**

**States:** 🔎 candidate (seen in source or docs; not yet reproduced) · 🧪 reproduced · 📮 filed ·
✅ fixed upstream · ✖ our misuse (closed here)

## To verify first

The items below come from a source and docs survey (2026-11-11, sereus checkout at 1.21.0, bonum on
1.22.0). They are leads, not findings, until a repro confirms them.

### S1 — A multi-table write may land partially  🔎
**Why it matters:** a Bonum transaction is a `txn` row plus its `entry` rows, and their indexes. If
another member could see the `txn` without its entries, the books would appear out of balance. That
breaks the core accounting invariant.
**Source:** optimystic `docs/transactions.md` (~l.88–104): a transaction across several collections is
"atomicity of intent + eventual, reported visibility, not all-or-nothing", and a partial commit can
half-land.
**To do:** repro on a two-node strand. Write txn+entries on node A, read from node B under fault
injection (drop the link mid-commit), and check whether B can ever see an unbalanced transaction.
Then ask upstream what an app should rely on.

### S2 — quoomb-cli README documents options that don't exist  🔎
`quereus/packages/quoomb-cli/README.md` lists `--store`, `--sync`, `--format csv` and `--no-header`.
`src/bin/quoomb.ts` has `-j/--json`, `-f/--file`, `-c/--cmd`, `--config`, `--no-autoload` and
`--no-color`. A docs fix; a PR candidate.

### S3 — quoomb's plugin loader drops the plugin's `shutdown()`  🔎
`dynamicLoadModule` calls `registerPlugin` and discards the returned `shutdown`. In `-c` / `-f` mode
only `db.close()` runs, so a sereus-plugin session probably leaves its libp2p node running (the
process may not exit) and doesn't release its `FileRawStorage` lock cleanly.

### S4 — quoomb with the LevelDB plugin may not see tables from an earlier session  🔎
`quereus-plugin-leveldb` never calls `rehydrateCatalog`. Only quoomb-web does
(`quereus.worker.ts:626`). A fresh quoomb-cli session would then not see tables created earlier
unless their DDL is re-run. Bonum's own engine calls `rehydrateCatalog` itself, so this affects
ad-hoc quoomb use only.

### S5 — The sereus plugin seems to make a new peer identity every run  🔎
`composeStrand` passes no private key to `createLibp2pNode`. That is harmless for a scratch session.
It matters if quoomb were used as a long-lived strand peer.

### S6 — Materialized views can't be stored on Optimystic tables  🔎
`optimystic-module` has no `getBackingHost`, so an MV over strand tables falls back to memory and is
rebuilt each session. Unverified: whether a memory MV picks up writes that arrive from other members.
Bonum's balance sheet on p2p already falls back to its brute-force path (the p2p smoke logs it).
Directly relevant to report speed on the strand.

## Reproduced / filed

*(none yet)*
