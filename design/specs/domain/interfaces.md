# Interfaces — Storage & Sync

How Bonum's data is stored, persisted, and synchronized. Applies to every target: screens read and
write through a stable data layer and never depend on which backend is active. Concrete adapters and
config belong in generated consolidations.

## Two Backends

Every app (web, command line, mobile) runs the same engine against one of two interchangeable stores,
chosen by configuration:

- **Local:** a store on this device only. Persists across restarts; nothing is replicated. Used for
  single-device use, development, testing and demos.
- **Production (Sereus/Quereus):** distributed, peer-to-peer storage replicated across the user's
  cadre of devices and, when shared, other people's. Offline-first; changes sync in the background when
  connected. No central server.

Both sit behind one data-layer boundary. Screen code calls stable operations (e.g. "list
transactions", "create transaction") and is unaffected by which backend answers.

## Devices and members

Production storage follows the Sereus model:

- **A person is one party, and their devices are their cadre.** A browser, a phone and a home server
  can all be devices of one user. Each holds a full replica and can be used offline.
- **Books live in strands, and a strand is about who has access.** A strand holds any number of
  entities. Its members are *parties* (people or organizations), not devices, and every member can
  reach every entity in it through every device of their own cadre. Entities meant for different
  people go in different strands: for example, one strand for personal books and another shared with a
  business partner.
- **An app reaches any number of strands.** The entity list shows entities from every strand the user
  belongs to, and each entity shows which strand it is in.
- **The user always knows where things go.** Creating an entity asks which strand it goes in. Sharing
  is done by inviting people to a strand. Moving an entity to another strand moves its whole books, and
  says who gains or loses access.
- **Joining your own device** is done from one of your existing devices, by invitation or by
  scanning a code. The new device then finds your books on its own.
- **Sharing with another person** invites their party into a strand. Their devices can then reach
  those books, and only those books.
- **Creating books is an explicit act** ("create books", "share this entity"). A device that joins
  never creates or seeds books of its own.
- **Any device that runs Bonum can query the books directly in SQL** (the command line, or Quoomb),
  reading the same data the app uses.
- **A replica is not a backup.** A deletion replicates to every device, so point-in-time snapshots
  (the native-books format) are kept separately.

## Persistence & Recovery

- A returning user always restores their previous data.
- In production, redundancy comes from additional cadre nodes; records are removed through the UI,
  not by wiping storage.
- Sync is non-blocking and progress-aware, and degrades gracefully on conflict — the
  [invariants](./rules.md) must hold after any merge.

## Schema Alignment

The [schema contract](./schema.md) is the single source of truth for what data exists. Each backend
maps it to its own representation. When the schema changes, every backend is updated to match before
regenerating code. In production, a schema change never discards data: other devices and other
people's books live in the same store, so changes are additive.

## Selective Sharing

Production storage lets an owner share books with trusted parties (accountant, partner, advisor) by
inviting them to the strand that holds those entities, read or read/write. The strand is the unit of
sharing: to share one entity without the others, put it in a strand of its own. Sharing grants access
within the fabric; it never copies data to a central server.
