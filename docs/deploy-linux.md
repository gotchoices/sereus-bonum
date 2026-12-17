# Running Bonum on a Linux server, and reaching it from a laptop

This sets up the `bonum` command on an always-on Linux machine (a home server) as a member of your Sereus cadre,
running under systemd, kept in step with your GnuCash files by cron. A browser on your laptop then joins the same
cadre and shows the same books. Commands and options: [design/specs/cli/commands.md](../design/specs/cli/commands.md).

> **Large books: expect a slow first sync.** A book of ~18k transactions takes about 1 GB on a strand and about
> 2.6 GB of memory while its first sync runs, which took 31 minutes on a Mac. Later syncs write only what changed,
> and an unchanged file is skipped. To try a small book first, list just that one in `books.yaml`.

## How it fits together

- A **profile** (`~/.bonum/<profile>/`) is one party: your cadre, its owner key, and its books on one strand. One strand
  holds any number of entities, so **all your books can live in one profile**, one entity per GnuCash file.
  Use more profiles only for separate parties (for example a business with its own cadre).
- **`bonum serve`** keeps a profile's node and books open: the cadre's always-on member. systemd runs one per profile
  (`bonum@<profile>`). While it runs, every other `bonum -p <profile> …` (cron's `sync`, your `sql`, `invite-device`)
  is handed to it over a socket, so nothing fights over the books.
- Your **browser** joins the cadre with a device invitation from the server, dials the server directly on your LAN, and
  keeps its own replica of the books.

## 1. Install (on the server)

Needs Node 22 or newer and git. Yarn comes with Node's corepack.

```sh
corepack enable
git clone https://github.com/gotchoices/sereus-bonum.git ~/bonum && cd ~/bonum
yarn install
yarn cli --version                      # builds the core and the CLI; prints 0.0.0
mkdir -p ~/.local/bin && ln -sf ~/bonum/apps/cli/dist/bonum.js ~/.local/bin/bonum
bonum --help                            # ~/.local/bin must be on your PATH
```

## 2. Create your books

```sh
bonum -p home init --strand                         # a new party, with this server as its owner
bonum -p home listen /ip4/0.0.0.0/tcp/4002/ws --strand-port 4003   # accept connections on the LAN (two ports per profile)
bonum -p home found "Home books"                    # this party's books (a closed strand)
$EDITOR ~/.bonum/home/books.yaml                    # your GnuCash files, one entity each (see below)
bonum -p home sync                                  # the first sync
bonum -p home entities
```

`books.yaml`:

```yaml
books:
  - file: ~/gnucash/Small.gnucash
    entity: Small books
    mode: mirror        # default: Bonum follows GnuCash exactly, deletions included
```

The first port is the cadre's (joining, devices); the second carries the books themselves. Open both on the LAN if a
firewall is on, e.g. `sudo ufw allow from 192.168.0.0/16 to any port 4002:4003 proto tcp`.

## 3. Run it as a service

**User service** (recommended: runs as you, no root):

```sh
mkdir -p ~/.config/systemd/user
bonum service > ~/.config/systemd/user/bonum@.service
systemctl --user daemon-reload
systemctl --user enable --now bonum@home
sudo loginctl enable-linger "$USER"                 # keep it running while you're logged out
systemctl --user status bonum@home
journalctl --user -u bonum@home -f                  # its log
```

**System service** instead (runs at boot as the given user):

```sh
bonum service --system --user "$USER" > /tmp/bonum@.service
sudo mv /tmp/bonum@.service /etc/systemd/system/
sudo systemctl daemon-reload
sudo systemctl enable --now bonum@home
```

More profiles are more instances of the same unit: `systemctl --user enable --now bonum@business` (each with its own
`listen` and `--strand-port` ports).

The unit names the Node binary and the CLI by absolute path (as they were when `bonum service` ran). Re-run
`bonum service` after moving either, or after upgrading Node to a different path.

## 4. Keep it in step with GnuCash (cron)

`crontab -e`, then for example every 15 minutes:

```cron
*/15 * * * * /usr/bin/node $HOME/bonum/apps/cli/dist/bonum.js -p home sync >> $HOME/.bonum/home/sync.log 2>&1
```

(Use the Node path from `which node`: cron has a minimal PATH.) The sync is handed to the running service. A GnuCash
file that hasn't changed is skipped in milliseconds; a changed one is mirrored. Exit code 3 means some transactions
were left for review.

## 5. Join from your laptop's browser

On the laptop, run the web app in Sereus mode (in your clone of the repo):

```sh
cd apps/web && yarn dev:p2p                         # then open http://localhost:5173
```

The browser isn't set up yet, so it opens **Settings → Sereus**. On the server, mint a device invitation:

```sh
bonum -p home invite-device                         # handed to the running service; one use, 24 hours
```

Copy the `invitation` text (it starts with `sereus-invite:`), paste it into **Join my cadre**, and click **Join**. The
browser contacts the server, joins your cadre, receives the books, and lands on Home with your entities. **My
devices** then lists the server as *Always-on* and the browser as *this browser*.

Changes flow both ways: an entity or transaction added in the browser reaches the server's copy, and each sync from
GnuCash reaches the browser.

## Upgrading

Every device of a cadre must run the same build: transactions carry the exact database engine version, and a device
on another version refuses them. Upgrade the server and the laptop together, then reload every open browser tab:

```sh
cd ~/bonum && git pull && yarn install && yarn cli --version && systemctl --user restart bonum@home   # server
git pull && yarn install && (cd apps/web && yarn install)                                           # laptop
```

## Troubleshooting

| Symptom | Check |
|---|---|
| Join says "Couldn't reach your device" | The service is running (`systemctl --user status bonum@home`); both ports are open; the invitation was minted after `listen` was set (the invitation carries the server's addresses) |
| The browser joined but says the books are still arriving, or none of your devices holding them is reachable | The strand port (`--strand-port`) is open in the firewall, and the service was restarted after setting it |
| `bonum` says the profile "is in use by another bonum process" | A `serve` that isn't answering its socket. `systemctl --user restart bonum@home` |
| Changed `listen`, `--strand-port` or `relays` | Restart the service: the node reads them at start |
| Browser shows "This invitation has expired or was already used" | Mint a new one: invitations are single-use and last 24 hours |
| Start over on the laptop | Settings → Sereus → **Remove this browser's copy** (the server keeps everything) |
