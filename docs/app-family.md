# Bonum — app family structure

How the Bonum apps (web, CLI, later mobile) share one engine. This is the target shape; the steps to
reach it from today's single web app, each of which keeps the web app working, are in
[STATUS.md § J](STATUS.md#j-app-family-core--cli--sereus).

The structure follows Sereus Chat's ([`chat/docs/app-family.md`](../../chat/docs/app-family.md)):
the same principles, repository conventions and host contract. A pattern proven in one family should
carry over to the other, and anyone who has worked in one should be able to find their way around this one.

## Principles

1. **The engine is written once.** The schema, the data service, the balance machinery, import and
   merge, and the report math live in `packages/core` and are tested in Node. Apps contain
   presentation and platform wiring only.
2. **UI is written per platform.** There is no cross-framework UI layer. Screens bind to stores over
   the core's model.
3. **The app builds the node; the core uses it.** Bringing up a Sereus node (storage, transports, keys,
   relays) is platform work. The core is handed a running node, or an open local database, and never
   constructs one.
4. **One engine, two stores.** The same schema and SQL run against either store:
   - **local** — the Quereus store module on this device: IndexedDB in the browser, LevelDB in Node.
     It is the fast path and the test harness while the strand path hardens.
   - **strand** — Quereus over Optimystic, on a strand of the user's cadre. This is the production
     model: the user's devices, and the people they share with.
5. **Working software at every step.** Each phase of the move ends with the web app passing its full
   suite (typecheck, unit, regression, tripwires, e2e, and the p2p smoke). Extracting code never needs
   a data migration.
6. **Harden Sereus; don't route around it.** Bonum's mission includes proving the stack. When the stack
   blocks us we find out what Sereus needs in order to do the job, reduce it to a repro, and report it
   ([below](#when-the-stack-blocks-us)). A workaround is a last resort, behind a switch, with a revert
   test (the bar in [quereus-workarounds.md](./quereus-workarounds.md)).

## Members

| App | Folder | Platform | Framework | Role |
|-----|--------|----------|-----------|------|
| web | `apps/web` | Desktop browsers | SvelteKit | Day-to-day use: entry, ledgers, reports, reconciliation |
| cli | `apps/cli` | Node 22+ (Linux, macOS) | none | Automation: GnuCash sync, SQL, reports, backups; can be the always-on member of the cadre |
| mobile | `apps/mobile` | iOS / Android | NativeScript-Svelte ([project.md](../design/specs/project.md)) | Planned: lookups, quick entry, receipts |

Plus `test/stack`, a Node harness that drives the same core to reproduce Sereus-stack issues.

## Repository layout

```
bonum/
  apps/
    web/               SvelteKit (its own lockfile; not a workspace member)
    cli/               `bonum` command (workspace member)
  packages/
    core/              @bonum/core: protocol, model, engine, import, reports
  test/stack/          repros against the Sereus stack, using @bonum/core
  design/  docs/  mock/  tmp/
  package.json         Yarn workspace root: packages/*, apps/cli, test/stack
```

The repo follows chat's conventions, for chat's reasons:
- `apps/` holds deployables only, because Appeus treats every `apps/<name>` as a target.
- **The web app is not a workspace member.** It keeps its own lockfile and `node_modules`, depends on
  `"@bonum/core": "link:../../packages/core"`, and consumes the package's **built** `dist/`. Vite
  compiles only the app's own source.
- **The CLI is a member.** It has no framework or native modules, so it shares the workspace's
  single installed copy of the stack.
- **The core's stack dependencies are `peerDependencies`.** The web app pins exactly that list with
  Vite `resolve.dedupe`, and its build fails if two copies of `@serfab/cadre-core` or
  `@libp2p/interface` are bundled. (See chat's "Linked code must resolve the app's copy of the stack".)
- Packages are private (`"private": true`). There is no public API promise.
- **One stack version for the family.** A root script (after chat's `yarn stack`) bumps the
  `dependencies` **and** `resolutions` in every manifest together. The stack packages are
  version-coupled, so they always move as one set.

## Layers and dependency rules

```
   UI (per app)          screens, navigation, Svelte stores
        │ calls
   model                 DataService + import / export / reports      ┐
        │ implemented by                                              │
   engine                SQL over one Quereus Database                │ packages/core
        │ opened by                                                   │
   protocol              schema, sApp id, native-books format         ┘
        ▲
   host (per app)        a store: an opened local database, or a running cadre node
```

- `packages/core` imports no platform module (`window`, `localStorage`, `fs`) and no UI framework,
  and never reads `import.meta.env`. Its runtime dependencies are Quereus and the Sereus stack (as
  peers) plus pure-JS libraries such as gzip and an XML parser.
- Platform capabilities arrive in a host when the model is created, never through module imports.
- Apps depend on packages. Packages never import from apps, and apps never import from each other.
- Screens never touch the stack. Each app imports the stack only where it builds its host.

## `packages/core`

| Module | Holds | From today's `apps/web/src/lib/` |
|---|---|---|
| `protocol` | The executable schema (`schema.qsql`), sApp id and version, the native-books file format | `data/production/schema.qsql`, `import/native.ts` (format) |
| `model` | The `DataService` interface and the domain types | `data/types.ts` |
| `engine` | The Quereus implementation: queries, writes, balance MVs, seeding, the local schema-version check | `data/production/{service,db,seed}.ts` |
| `import` | The generic merge/mirror engine and native dump/restore, plus a source-module interface. Takes bytes or text, not a browser `File` | `import/{import-service,native,types}.ts` |
| `import/gnucash` | The GnuCash source module (pure-JS XML parsing). Optional: an app includes the sources it wants, and QuickBooks would be a sibling module | `import/gnucash-parser.ts` |
| `report` | Pure report math: conversion, entry math, presentation | `report/{convert,entry-math,format,present}.ts` |
| `log` | A small logger; the host sets the level and the sink | `logger.ts` |
| `testing` | A Node host over a LevelDB store, and contract tests every store must pass | new |

These stay in the web app: the Svelte stores, `config.ts` (`VITE_*`), the screens, `utils/` that
depend on settings stores, and the `mock` (sql.js) backend. The mock is a web demo backend, and
whether it moves into the core, or is retired, is decided later.

## The host

What an app supplies to create the model:

```ts
// @bonum/core/engine (host.ts), as built in J3
interface EngineOptions {
  store: LocalStore | StrandStore;
  seed?: SeedOptions;                  // demo entities / transactions for new books (web demo; off for the CLI)
}

interface LocalStore {                 // quereus-local today; LevelDB under the CLI
  kind: 'local';
  plugin: () => Promise<StorePlugin>;  // the Quereus store plugin, loaded lazily
  config: Record<string, unknown>;     // e.g. { databaseName: 'bonum' } or { basePath }
}                                      // the engine registers it, rehydrates, checks the schema version, seeds

interface StrandStore {
  kind: 'strand';
  open: () => Promise<Database>;       // the app's node starts / joins the strand and hands over its database
  close?: () => Promise<void>;
  founder: boolean;                    // only a founder seeds, and only an empty strand
}
```

Other host capabilities arrive the same way: `parseXml` for source modules (browser `DOMParser`, or
`@xmldom/xmldom` in Node), and the log level and sink (`configureLog`). **J5** grows `StrandStore` into
chat's `NodeHost` (`ensureStarted`, `on(...)`, relays, `onRebuilt`), so the model can open every Bonum strand
the node attaches.

- **`NodeHost` is chat's interface as-is**, so a host written for one family fits the other.
  - **Web:** a wrapper over a `CadreNode` the app builds, after `sereus/packages/reference-app-web/src/lib/cadre-web.ts`.
  - **CLI:** cadre-core with its file stores (`FileRawStorage`, file key store, joined-strands store).
  - **Mobile:** the platform's node kit.
- **`DurableSlot`** is cadre-core's shape (`load` / `save` of text). The model owns what goes in each slot.
- **Schema versions differ by store.**
  - **local** keeps today's rule: a version mismatch rebuilds the database and the user re-imports.
  - **strand** never discards data. Members' books live there, so schema changes must be additive
    (nullable columns or columns with defaults). Every member applies its own schema on connect.
- **No writes before the first sync.** A device that joins an existing strand must not seed the
  catalog (units, account groups) before it has synced. Seeding belongs to whoever *founds* the strand,
  as an explicit act, never as a side effect of finding an empty database.

## Cadre and strands

This follows the Sereus model. A person is one **party**. That party's devices are the nodes of
**their cadre**. A strand's **members** are parties, not devices.

```
Strand "Bateman household books"   (members = parties)
├── Member: Kyle  ── Kyle's cadre:  Linux CLI (owner key) · laptop browser · phone
└── Member: Alice ── Alice's cadre: her browser · her phone
```

- **Any app can found a strand and hold owner keys,** CLI or browser. Founding is an explicit user
  act ("create books", "share this entity").
- **Your own devices join your cadre,** by device invitation, owner grant or claim. They then find the
  party's strands from the owner-signed `Strand` rows and attach automatically.
- **Other people join a strand** by strand invitation, which makes their party a member.
- **Every node that runs bonum's schema can run SQL against its own replica.** Storage-only nodes
  (cadre-host, rented provider nodes) hold blocks but not tables.
- **Reachability:**
  - A browser tab cannot listen. It can always dial out to a reachable node, but it is dialable only
    through a relay.
  - A CLI on the LAN or with a public port needs no relay. Behind NAT, it needs a relay or a port
    mapping.
  - Whether an invitation can be redeemed depends on the redeemer reaching the issuer
    (`invitationReach()`).
- **A replica is not a backup.** A delete or a bad merge replicates to every device. The CLI's backup
  job writes point-in-time snapshots in the native-books format.

**Entities and strands (decided 2026-11-11).** A strand is an access boundary, not a container for one
entity:
- A strand holds any number of entities, and its members can reach all of them.
- An app reaches any number of strands, and the entity list spans them all.
- The user always chooses explicitly: a new entity asks which strand it goes in, and moving an entity
  between strands is an explicit act that says who gains or loses access.

What that means for the engine:
- **One database per strand.** The model keeps a map from strand to database, plus an entity →
  strand index built from each strand's `entity` table. Entity ids are UUIDs, so they never collide
  across strands.
- **Each operation runs against its entity's strand.** A transaction, ledger or report never spans
  strands; every query today is already entity-scoped.
- **Cross-entity reads fan out and merge:** the entity list, and cross-entity search.
- **Each strand carries its own catalog** (units, account groups), seeded when it is founded.
- **Moving an entity** is an export into the target strand followed by a delete from the source, as
  one user action with a confirmation. It can't be a single transaction, because two strands are two
  databases.
- **A local store is one more database** in the same map, a private "strand" of one device. So the
  same routing covers local-only use.
- **Cost to measure:** every strand is its own libp2p network on every device. Measure the cost of
  N strands in a browser tab (memory, connections, start time) in J5–J6, before the UI encourages
  many strands.

## What each app owns

- **web:** Vite and SvelteKit wiring. Its host: the IndexedDB store plugin, and a `CadreNode` over
  IndexedDB storage with WebSocket and circuit-relay transports. Also the screens, Svelte stores, the
  Sereus settings screen (devices, owner keys, relays, sharing), and the mock backend.
- **cli:** argument parsing and output formats, the profile folder, its host (a LevelDB store plugin,
  or a `CadreNode` with cadre-core's file stores), the GnuCash sync configuration, and running under
  cron or systemd.
- **mobile (later):** the NativeScript node kit and storage, screens, and device features (camera for
  receipts).

## When the stack blocks us

The aim is a stack that can do what Bonum needs, not a Bonum that avoids the stack.

1. **Find what Sereus needs.** Read the relevant cadre-core, optimystic or quereus source and docs.
   Decide whether it is a bug, a missing capability, or our misuse. Our misuse is fixed here.
2. **Reduce it.** Write a minimal repro in `test/stack/` that drives `@bonum/core` (or the bare stack)
   in Node and states expected versus actual behavior.
3. **Record it** in [sereus-findings.md](./sereus-findings.md): symptom, repro, diagnosis, the upstream
   link once filed, and what we do meanwhile.
4. **Report it.** Draft the issue in `tmp/` with the repro. It is posted only with Kyle's approval.
   Open a PR as well when we understand the fix.
5. **Meanwhile**, a workaround only behind a switch, with a test that tells us when to remove it.
