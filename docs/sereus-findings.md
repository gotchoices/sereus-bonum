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

### S6 — Materialized views can't be stored on Optimystic tables  🔎 (related upstream: [optimystic#58](https://github.com/gotchoices/Optimystic/issues/58), ✅ fixed in 1.28: an MV over an Optimystic table now follows other members' commits)
`optimystic-module` has no `getBackingHost`, so an MV over strand tables falls back to memory and is
rebuilt each session. Unverified: whether a memory MV picks up writes that arrive from other members.
Bonum's balance sheet on p2p already falls back to its brute-force path (the p2p smoke logs it).
Directly relevant to report speed on the strand.
**Update (optimystic 1.29.1, 2026-11-24):** #58 is fixed: the plugin rebuilds every MV over a table
(`refresh materialized view`) when another machine's commit arrives, after the running statement
(plugin README § *Materialized views over Optimystic tables*). The view is still kept in memory
(still no `getBackingHost`), so it is rebuilt at each start and in full on each remote commit. For Bonum's
monthly balance MV that is a full pass over the entries per arriving commit; measure it before declaring the MV in
the strand schema.

## Reproduced / filed

### S7 — A transaction over 7.5 MiB fails late, and sometimes with the wrong error  ✅ [optimystic#61](https://github.com/gotchoices/Optimystic/issues/61) (fixed in 1.28)
**Seen:** `bonum sync` mirroring Kyle.gnucash (18,414 txns, ~56k rows, one SQL transaction) into a solo strand ran
for 4 min 23 s of CPU, peaked at 3.3 GB RSS, then failed with `BlockTooLargeError` (a 9.2 MB block).
**The contract (fine):** Optimystic caps a transaction's pend, and any block, at 7.5 MiB (`MAX_TRANSACTION_BYTES`,
db-core `network/transaction-size.js`): *"A writer with more to save than this splits it into several transactions."*
Bonum's bulk write has to split on a strand: see "Meanwhile".
**Repro:** `node test/stack/large-transaction.mjs 1 4 10` (bare stack: quereus-plugin-sereus, solo node, network
transactor, file storage; rows of ~1 KiB inside one `begin … commit`):

| data | outcome |
|---|---|
| 1 MiB | committed |
| 4 MiB | `TransactionTooLargeError`: encodes to 8.9 MB. Correct, and its advice is right |
| 10 MiB | `BlockTooLargeError`: an 11.5 MB block. The **wrong** error: block-size.js says it should only name "a block that outgrew the limit some other way" |

**Also:** (a) the encoded pend is ~2.2× the row data, so a transaction holds only ~3.4 MiB of rows. Worth stating in
the docs, since writers must size their batches. (b) The limit is found only at commit, after all staging: Bonum's
case spent minutes and gigabytes first. A size check while staging would fail fast. (c) Staging blocks the event loop
for the whole transaction (a 100 ms timer never fired during 10–20 s runs).
**Ask:** check transaction size before block size (or make the block error carry the transaction advice); consider
an early size check while staging; document the ~2.2× encoding factor.
**Meanwhile:** the engine splits bulk writes on strand stores into commits of whole transactions (each with all its
entries, so every commit leaves the books balanced).
**Fixed (optimystic 1.29.1, re-run 2026-11-24):** 4 MiB still gives `TransactionTooLargeError` at commit; 10 MiB now
fails **while staging** ("insert failed: the transaction staged so far encodes to at least 7864670 bytes … split
it"), after 4 s and 0.5 GB instead of a late `BlockTooLargeError`. Bonum keeps its batching: the limit is the contract.

### S8 — FileRawStorage: the commit that crosses `checkpointBytes` waits for the whole checkpoint  📮 [optimystic#62](https://github.com/gotchoices/Optimystic/issues/62) (improved in 1.28; a checkpoint that falls behind still slows commits on 1.34)
**Diagnosed (2026-11-13, optimystic 1.27.0):** the stall follows the write log's checkpoint. There's none on
`MemoryRawStorage`, and it is the same with `transactor: 'local'`. It moves with `checkpointBytes` (16 MiB default →
every ~38 commits; 4 MiB → shorter and ~4× as often; 64 MiB → none within 120 commits, but commits slow to 1–1.7 s as
the log grows). Follow-on to optimystic#37. The first measurements are kept below.

**Repro:** `node test/stack/commit-latency.mjs 60 50` (same bare setup; sequential transactions of 50 rows × ~230 bytes).
Median commit 140–330 ms, flat as the table grows, but individual commits take **4–9 s with almost no CPU** (an
8.7 s commit used 55 ms of CPU), so the commit is waiting, not working:

| rows per commit | stalled commits (wall s, CPU s) | rows committed before the first stall |
|---|---|---|
| 50 | #43 (7.2), #43 (6.6, 0.9), #43 (5.9, 0.4); one run also #21 (5.0) | ~2,150 (3 of 4 runs) |
| 100 | #26 (6.3), #44 (4.3); #26 (6.3, 0.5), #48 (7.2, 0.5) | ~2,600 |
| 25 | #60 (8.7, 0.06), then #61–62 (3–4 s) | ~1,500 |

The first stall lands at a consistent point in the data, roughly independent of commit size, and repeats later. That
suggests a structural event (a log or tree block rolling over at `BLOCK_TARGET_BYTES`?) whose new block waits on a
timeout (a peer or cohort lookup on a node with no peers?). Measured on a loaded machine (load average 7–15).
Commits 2–4 of some runs also wait ~2 s each.
**Ask:** what does a solo node's commit wait for there? A single-member cohort should commit without a network wait.
**Meanwhile:** nothing to do in Bonum. It adds seconds to large syncs.
**Fixed (optimystic 1.29.1, re-run 2026-11-24):** `commit-latency.mjs 60 50`: median 145 ms, p90 197 ms, max 289 ms,
no commit over 2 s (was 4–9 s stalls). The issue is still open upstream; say so on it when convenient.
**Re-run for the maintainer (optimystic 1.34.0, 2026-12-16), `commit-latency.mjs 120 50`:** the one long stall is
gone, but a checkpoint that falls behind still slows a run of commits. Default 16 MiB: median 190–210 ms; commits
#82–93 take 1.0–2.5 s each at 100–200 ms CPU (max 1.6–3.5 s across three runs, depending on load), with
`checkpoint-behind` logged: "the log … reached 16916468 bytes … while the checkpoint before it had synced 155 of 1306
paths". 4 MiB: median 1.4 s, 34 of 120 over 2 s (load 16 during the run). 64 MiB: median 155 ms, max 215 ms, none
over 2 s. So the checkpoint's one-file-at-a-time sync is slower than the commits on this Mac. A reply to #62 is
drafted, pending Kyle's approval.

### S9 — Every block a commit touches stores its own full copy of the commit's proof  ✅ [optimystic#60](https://github.com/gotchoices/Optimystic/issues/60) (fixed in 1.28)
**Seen:** mirroring Kyle.gnucash into a solo strand in batched commits (~1 MiB of rows each; 18,414 txns / 38,310
entries; Bonum's tables carry 16 secondary indexes). Stopped after 10 of 15 commits at **7.0 GB** on disk, growing
faster with each commit (0.8 → 1.9 GB per commit). The same book in the LevelDB store, with a second 11k-txn book,
is **37 MB**.
**Where it goes:** 94% is `proofs/`: 6.56 GB in 17,728 files. Block data is 176 MB, actions 131 MB, WAL 60 MB.
Each `proofs/<rev>.json` is the commit's whole consensus record, `message.operations` included (the commit's
complete set of operations, 89–541 KB here), and **a byte-identical copy is written under every block the commit
touched**:

| one commit | copies | each | total |
|---|---|---|---|
| largest | 3,383 | 528 KB | 1.75 GB |
| next | 2,966 | 463 KB | 1.34 GB |
| next | 2,742 | 428 KB | 1.15 GB |

So storage per commit ≈ (blocks touched) × (size of the commit's operations). Both grow with the commit, and blocks
touched grows as the trees grow. Total ≈ rows × batch size: quadratic in batch size and super-linear overall.
**Bare repro:** `node test/stack/proof-copies.mjs 5 500 4` (one table, 4 indexes, 5 commits of 500 rows): block
data 4.3 MB, proofs **24.4 MB** in 816 files but only 7 distinct proofs (a 43 KB one stored 267 times). The proof also
grows commit by commit (12 → 43 KB) at a constant 500 rows.
**Ask:** store the proof once per commit (keyed by its message hash) and reference it from each block revision.
Also ask whether replication sends one copy per block too (network amplification on top of storage).
**Meanwhile:** smaller commits cut it roughly in proportion, but don't fix it. The real books stay on local stores;
strand work continues on the small fixtures.
**Scaling (1.27.0):** proofs ÷ block data = 1.4× with 1 index, 5.7× with 4, 11.7× with 8. Written by the generic `db-p2p` storage layer (`BlockStorage.saveBlockProof` → `KvRawStorage.putProof`), so every driver is affected, IndexedDB included.
**Fixed (optimystic 1.29.1, re-run 2026-11-24):** the repro's proofs went 24.4 MB → 0.1 MB (one commit-proof per
commit, a small reference per block). **The real book now fits:** Kyle.gnucash mirrored whole into a fresh solo strand
(15 commits) in 61 min, **986 MB** on disk (blocks 320 MB, actions 314 MB, the rest small files), 1.9 GB peak RSS;
reads back correctly, and a re-sync of the unchanged file is skipped. Still ~25× the LevelDB store, and slow to
write on this Mac (S11).

### S10 — The browser's edge-node platform isn't packaged  💡 (suggestion)
cadre-core's `createEdgeNode` needs a platform: a key store, node-local records and raw storage per scope, plus
transports. Sereus ships that for React Native as `@serfab/cadre-rn`, but for the browser it exists only inside
`reference-app-web` (`web-edge-platform.ts`, `node-local-slots.ts`, `strand-storage.ts`, ~400 lines). Bonum copied it
(`apps/web/src/lib/data/production/sereus/`, with attribution), as Sereus Chat's web target would. **Ask:** publish
it as a package (`@serfab/cadre-web`?), so web apps don't each fork the reference app's storage names and durability
choices.
**Still unpackaged at Sereus 2.5 (2026-12-16);** the reference app's glue changed again in 1.25 (node storage) and Bonum re-synced it by hand. The new `@serfab/cadre-client` (UI-less cadre management) is the natural home to propose.
**Agreed with Kyle (2026-11-14): worth proposing.** When it is proposed, first survey the other `ser/` apps with web
versions (erp is the prime candidate) for their own copies of this glue, and name in the proposal which apps should
adopt the common module.
**Survey (2026-11-14):** no other `ser/` app has its own copy of the *browser* glue yet. erp's web app runs its cadre
node on the **server** (SvelteKit `lib/server/data.ts`, `FileRawStorage`, cadre-core), not in the browser; taleus's web
UI has no Sereus dependencies; chat has no web target yet. So for the browser module, the adopters would be Bonum (to
swap its copy) and chat's planned web target. **A second candidate surfaced:** a common *Node* host (cadre-core node
over cadre-core's file stores, owner genesis, closing block stores on stop). Bonum's CLI (`apps/cli/src/node.ts`),
chat's serchat (`apps/cli/src/host.ts`) and erp's server each build one today. Worth proposing together.

### S11 — FileRawStorage writes a commit's files one at a time  🔎 (not filed; probably not worth it)
**Seen (optimystic 1.29.1, 2026-11-24):** mirroring Kyle.gnucash into a solo strand took 61 min at 1–5% CPU.
`commit-fsyncs.mjs 500 4 1` with `FSOPS=1` put the time in `FileWriteLog.applyBatch`'s `mkdir` + `writeFile` per
entry, awaited one by one: 432 writes = 15 s of a 20 s commit, while a plain small-file create cost 22–38 ms here.
**Re-measured (optimystic 1.34.0, 2026-12-16):** the same probe (`file-create-cost.mjs`) now gives 0.5–0.7 ms per
file in sequence and fsync about 1 ms, and the whole mirror took **31 min** (1.0 GB, 2.6 GB peak RSS). The November
figures came from a disk saturated by other jobs at the time, not from the stack. `applyBatch` is still sequential
(unchanged through 1.34), so concurrency would still help somewhat, but it is not the bottleneck it looked like.
**Meanwhile:** nothing to file. Re-check on the Linux server's first sync.
