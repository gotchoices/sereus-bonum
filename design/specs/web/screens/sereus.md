# Spec: Sereus (devices and cadre)

**Route:** `/sereus` (reached from Settings → Sereus)
**Status:** Draft (J6)
**Stories:** [web/10-sharing.md](../../../stories/web/10-sharing.md) steps 1–2,
[cli/01-gnucash-mirror.md](../../../stories/cli/01-gnucash-mirror.md) step 3

---

## Purpose

Connect this browser to the user's Sereus cadre: start books on this device, or join the cadre the user already
has (for example, the always-on `bonum` command on a home server), and see the devices that make it up. The model
is in [domain/interfaces.md](../../domain/interfaces.md) § Devices and members: a person is one party, their devices
are their cadre, and books live in strands.

This screen applies to the Sereus mode of the app. In local mode (books on this browser only) it says so and
explains how to switch.

---

## This Device

Always shown at the top.

- **Status:** Not set up · Starting · Joining · Online · Offline (a reason, e.g. "can't reach your other
  devices") · Removed from the cadre.
- **Device id:** this browser's peer id, shortened, with a copy button.
- **Role:** Owner (can invite devices) or Member.
- **Books:** the name of the books this device holds, and whether they are in step with the cadre ("up to date",
  "receiving…", "waiting for another device").

---

## First Run: Two Choices

When this browser is not set up yet, the screen offers exactly two actions. Neither happens on its own.

### Start new books here
- Creates a new cadre with this browser as its owner, and new books in it (the base catalog of units and account
  groups, plus the demo entities, as today).
- Confirmation says this device is now the only copy, and suggests adding an always-on device.

### Join my cadre
- A field for an invitation (pasted text; a QR scan on devices with a camera). The invitation comes from one of
  the user's devices that is online: `bonum invite-device` on the command line, or **Invite a device** below on
  another browser.
- On Join: progress ("contacting your device…", "receiving your books…"). On success the user lands on Home with
  the cadre's books. This device writes nothing before its first sync.
- Errors, each with what to do next:
  - "This invitation has expired or was already used": ask the other device for a new one.
  - "Couldn't reach your device": the inviting device must be online, and reachable from this browser.
  - "This invitation is for a different cadre": shown when this browser already belongs to one.

---

## My Devices

Once set up: the devices of the cadre, from the cadre's own records.

| Column | Shows |
|---|---|
| Device | Peer id, shortened; "this browser" for this one |
| Kind | Always-on (server) or occasional (browser, phone) |
| Last seen | Relative time |

Empty state is impossible: this device is always listed.

### Invite a device (owners only)
- Produces an invitation (text plus a QR code) that admits one device to this cadre and nothing else. It expires
  after 24 hours or one use.
- A browser can't accept connections on its own. If the cadre has no reachable device (no always-on device and no
  relay), the screen says so and suggests inviting from the always-on device instead.

---

## Owner Keys

The cadre's owner keys: label, whether this device holds it.

- **Export** (when this device holds a key): the key as text, locked with a passphrase when one is given, with a
  warning that anyone holding it can act as the cadre's owner.
- **Import** (when it doesn't): paste a key exported from another device, plus its passphrase. This device becomes
  an owner once the cadre lists that key.

---

## Relays

The relays this device uses to be reachable: list, add (address), remove. A change restarts the connection.

---

## Leave This Device

At the bottom, separated: "Remove this browser's copy". It deletes this device's books and identity from this
browser after a confirmation that names what is lost. The cadre and its other devices keep everything.

---

## Acceptance Criteria

- [ ] A browser joins a cadre founded by `bonum` from that command's `invite-device` invitation, and then shows the
      same entities and balances the command reports.
- [ ] A change made in the browser reaches the `bonum` device, and the reverse.
- [ ] Neither choice on first run happens without the user asking; a joining browser seeds nothing.
- [ ] My Devices lists both the browser and the `bonum` device.
- [ ] Each join error explains what to do next.
