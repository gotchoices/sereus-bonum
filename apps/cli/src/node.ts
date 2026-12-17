// The CLI's cadre node (strand profiles): a cadre-core node kept on disk in the profile folder, with the file-backed
// stores sereus's own cadre-cli uses. Modelled on Sereus Chat's serchat host (chat/apps/cli/src/host.ts); see
// docs/app-family.md § The host. The node is shaped like a server: it listens when the profile says so and keeps no
// hibernation, so it can be the always-on member of the cadre (`bonum serve`, J7).
import { join } from 'node:path';
import {
  CadreNode, DEFAULT_IDENTITY_KEY_ID, generateStrandMemberKey, decodeCadreInvitation, exportOwnerKey, importOwnerKeyInto,
  StrandSeatUnobtainableError, StrandAwaitingFirstSyncError,
  type CadreNodeConfig, type StrandInstance, type CadreMachine, type CadreOwnerKey,
} from '@serfab/cadre-core';
import { FileKeyStore } from '@serfab/cadre-core/key-store-file';
import { runOwnerGenesis, wireJoinedOwnerKey } from '@serfab/cadre-core/edge-node';
import { FileTrustedOwnerStore } from '@serfab/cadre-core/trusted-owner-store-file';
import { FileBootstrapPeerStore } from '@serfab/cadre-core/bootstrap-peer-store-file';
import { FileEnrolledMachineStore } from '@serfab/cadre-core/enrolled-machine-store-file';
import { FileStrandNetworkStateStore } from '@serfab/cadre-core/strand-network-state-file';
import { FileStrandListenPortStore } from '@serfab/cadre-core/strand-listen-port-store-file';
import { createSharedStrandWsListener } from '@serfab/cadre-core/strand-shared-ws';
import { fileNodeStorage } from '@optimystic/db-p2p-storage-fs';
import type { OpenNodeStorage } from '@optimystic/db-p2p';
import { webSockets } from '@libp2p/websockets';
import { circuitRelayTransport } from '@libp2p/circuit-relay-v2';
import { SAPP_ID, bonumSAppConfig } from '@bonum/core';
import { CliError, EXIT } from './errors.js';
import { note } from './output.js';

/** Bonum's app config for every strand it attaches: the schema in its strand form (protocol/schema.ts). */
export const BONUM_SAPP = bonumSAppConfig();

export interface NodeOptions {
  /** The profile folder: keys/, node/ and blocks/ live under it. */
  dir: string;
  partyId: string;
  relays: string[];
  listen: string[];
  /** How long to wait for a strand to be offered and become writable. */
  waitMs: number;
  /**
   * This profile joined an existing party (by device invitation) rather than founding one. A joined machine never
   * runs owner genesis, which would try to seat it as a second founding owner; it only wires an owner key the party
   * already lists (cadre-core's wireJoinedOwnerKey).
   */
  joined: boolean;
  /**
   * Its node class: `server` for the always-on member (`bonum serve`), `device` for a one-shot command. Other devices
   * show it as the machine's kind (Settings → Sereus → My devices).
   */
  nodeClass?: 'server' | 'device';
  /** The one WebSocket port all this device's strand nodes listen on (`listen --strand-port`); unset, each picks its own. */
  strandPort?: number;
}

export class CliNode {
  private node: CadreNode | null = null;
  /**
   * Every block store this host built. The one that builds a store closes it: Optimystic groups writes in memory
   * and flushes on a timer, so a store left open loses its last writes when the process exits (measured by
   * Sereus Chat: test/stack/offline-restart-hides-peer-rows.mjs).
   */
  private readonly stores: OpenNodeStorage[] = [];
  private readonly keyStore: FileKeyStore;
  owner = false;

  get waitMs(): number { return this.opts.waitMs; }

  constructor(private readonly opts: NodeOptions) {
    this.keyStore = new FileKeyStore(join(opts.dir, 'keys'));
  }

  get running(): CadreNode {
    if (!this.node) throw new Error('the cadre node is not running');
    return this.node;
  }

  async start(): Promise<void> {
    const { dir, partyId } = this.opts;
    const nodeDir = join(dir, 'node');
    const config: CadreNodeConfig = {
      keyStore: this.keyStore,
      identityKeyId: DEFAULT_IDENTITY_KEY_ID,
      controlNetwork: { partyId, bootstrapNodes: [] },
      nodeClass: this.opts.nodeClass ?? 'device',
      storage: {
        // One scope's blocks, key-value records and blob pieces; cadre-core closes nothing it is handed, so stop() does.
        open: async (scope: string) => {
          const store = fileNodeStorage(join(dir, 'blocks', scope));
          this.stores.push(store);
          return store;
        },
      },
      network: {
        transports: [webSockets(), circuitRelayTransport()] as never,
        listenAddrs: this.opts.listen,
        // A fixed port for the books' strand nodes, so a firewall or router can open it (needs a ws listen address).
        ...(this.opts.strandPort ? { strandWsPort: this.opts.strandPort, strandWsListener: createSharedStrandWsListener() } : {}),
        relayAddrs: this.opts.relays,
        requireRelay: false,
        // Plain ws://, loopback and LAN addresses are fine to dial: Noise and the pinned peer id decide who answers.
        connectionGater: { denyDialMultiaddr: () => false },
      },
      strandFilter: { mode: 'sAppId', sAppId: SAPP_ID },
      hibernation: { enabled: false },
      requireSignedSchemas: false,
      trustedOwners: { store: await FileTrustedOwnerStore.open(nodeDir, partyId) },
      bootstrapPeers: { store: await FileBootstrapPeerStore.open(nodeDir, partyId) },
      enrolledMachines: { store: await FileEnrolledMachineStore.open(nodeDir, partyId) },
      strandNetworkState: { store: await FileStrandNetworkStateStore.open(nodeDir, partyId) },
      // Each strand node rebinds the port it last used, so the addresses other devices hold survive a restart.
      strandListenPorts: { store: await FileStrandListenPortStore.open(nodeDir, partyId) },
    };
    const node = new CadreNode(config);
    await node.start();
    this.node = node;
    // Owner genesis on every start, as cadre-core's edge node runs it (idempotent, bounded, fail-soft): the owner
    // slot's key, made on the first start, becomes the founding owner. An owner can found strands and invite devices.
    if (this.opts.joined) {
      // Not the founder. An owner here only if the party already lists this slot's key (an owner grant, an import).
      this.owner = (await wireJoinedOwnerKey(node, { keyStore: this.keyStore })) === 'enrolled';
    } else {
      const genesis = await runOwnerGenesis(node, { keyStore: this.keyStore, label: 'bonum-cli' });
      this.owner = genesis === 'enrolled';
      if (!this.owner) note(`warning: owner genesis: ${genesis}`);
    }
  }

  async stop(): Promise<void> {
    const node = this.node;
    this.node = null;
    if (node) await node.stop();
    await Promise.allSettled(this.stores.splice(0).map((s) => s.close()));
  }

  /** This node's listening addresses (what an invitation tells another device to dial). */
  listenAddrs(): string[] {
    return this.running.getControlNode()?.getMultiaddrs().map((a) => a.toString()) ?? [];
  }

  /** The cadre's machines (`devices`). */
  machines(): Promise<CadreMachine[]> {
    return this.running.listMachines();
  }

  /** The party's owner keys (`owner-keys`). */
  ownerKeys(): Promise<CadreOwnerKey[]> {
    return this.running.listOwnerKeys();
  }

  /** This device's owner key as export text (locked with `passphrase` when given). Throws when it holds none. */
  exportOwnerKey(passphrase?: string) {
    return exportOwnerKey(this.keyStore, passphrase ? { passphrase } : {});
  }

  /** Import owner-key text into this device's owner slot; wired at once when the party lists it as an owner. */
  async importOwnerKey(text: string, passphrase?: string) {
    const result = await importOwnerKeyInto(this.keyStore, this.node, text.trim(), passphrase);
    if (result.wired) this.owner = true;
    return result;
  }

  /** Mint a device invitation: admits one machine to this cadre, and nothing else. Owner only. */
  async inviteDevice(opts: { uses?: number; expiresInMs?: number } = {}) {
    if (!this.owner) throw new CliError(EXIT.error, 'only an owner of the cadre can invite a device');
    return this.running.createCadreInvitation(opts);
  }

  /** Join the cadre an invitation names, waiting (up to waitMs) for a member to answer. */
  async redeem(encoded: string): Promise<void> {
    const invitation = decodeCadreInvitation(encoded);
    const abort = AbortSignal.timeout(this.opts.waitMs);
    await this.running.redeemCadreInvitation(invitation, { waitForMember: true, signal: abort });
  }

  /** Bonum strands this party has (offered by the control network, or already running). */
  bonumStrandIds(): string[] {
    const node = this.running;
    return [...new Set([...node.getStrands().keys(), ...node.getDiscoveredStrands().keys()])];
  }

  /** Found a closed Bonum strand: this party's books. Returns the strand id. */
  async found(strandId: string): Promise<StrandInstance> {
    if (!this.owner) throw new CliError(EXIT.error, 'this node is not an owner of its cadre, so it cannot found books');
    const { instance, strandRow } = await this.running.foundStrand({
      strandId, type: 'c', memberPrivateKey: await generateStrandMemberKey(), sAppConfig: BONUM_SAPP,
    });
    // A closed strand without its membership key could never admit anyone (Sereus Chat checks the same).
    if (!strandRow.MemberPrivateKey) throw new CliError(EXIT.error, `strand ${strandId} was founded without a membership key`);
    return instance;
  }

  /**
   * The running instance of one of this party's strands. A strand comes back after a restart as an offer from the
   * control network; attach it with Bonum's app config, then wait until it is writable.
   */
  async attach(strandId: string): Promise<StrandInstance> {
    const node = this.running;
    const deadline = Date.now() + this.opts.waitMs;
    let instance = node.getStrands().get(strandId);
    try {
      while (!instance) {
        const row = node.getDiscoveredStrands().get(strandId);
        if (row) {
          instance = await node.addStrand({ strandRow: row, sAppConfig: BONUM_SAPP });
          break;
        }
        if (Date.now() > deadline) {
          throw new CliError(EXIT.unavailable, `the books' strand ${strandId} was not offered within ${this.opts.waitMs / 1000}s`);
        }
        await new Promise((r) => setTimeout(r, 250));
        instance = node.getStrands().get(strandId);
      }
      if (instance.status !== 'active') {
        instance = await node.whenStrandWritable(strandId, { timeoutMs: Math.max(1000, deadline - Date.now()) });
      }
    } catch (e) {
      throw attachError(e, this.opts.waitMs / 1000);
    }
    return instance;
  }
}

/** What a failed attach means for the user: cadre-core's seat errors carry their remedy; a timeout says what it waited for. */
function attachError(e: unknown, waitSeconds: number): unknown {
  if (e instanceof StrandSeatUnobtainableError) {
    return new CliError(EXIT.unavailable, `this device can't write the books (${e.reason}): ${e.message}`);
  }
  if (e instanceof StrandAwaitingFirstSyncError) {
    const what = {
      'awaiting-member': 'no other device holding the books could be reached',
      'first-sync': 'the books were still arriving from another device',
      seat: 'this device was still waiting to be admitted to the books',
    }[e.phase];
    return new CliError(EXIT.unavailable, `the books weren't ready within ${waitSeconds}s: ${what}. Try again, or raise --wait`);
  }
  return e;
}
