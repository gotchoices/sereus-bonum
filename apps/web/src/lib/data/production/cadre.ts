// The browser's Sereus device: cadre-core's edge node (createEdgeNode) over IndexedDB (./sereus/), and this party's
// Bonum books on a strand. See docs/app-family.md § Cadre and strands and design/specs/web/screens/sereus.md.
//
// A browser is one device of the user's cadre. It is either not set up, or set up one of two ways, each an explicit act:
//   foundBooks()  — a new party with this browser as its owner, and new books (a closed strand) in it;
//   joinCadre()   — this browser joins the user's existing cadre with a device invitation from one of its devices
//                   (for example `bonum invite-device`), and receives the party's books from the cadre.
// The edge node keeps the start (party, relays, how it began) and restarts it on later loads.
import { decodeCadreInvitation, generateStrandMemberKey, type CadreMachine, type CadreOwnerKey, type CadreNode, type StrandInstance } from '@serfab/cadre-core';
import { attachStrandWhenWritable, type EdgeNodeStatus, type EdgeJoinProgress } from '@serfab/cadre-core/edge-node';
import type { Database } from '@quereus/quereus';
import { writable, type Readable } from 'svelte/store';
import { SAPP_ID, SAPP_VERSION, appSchemaDDL } from '@bonum/core';
import { log } from '$lib/logger';
import { createWebEdgeNode } from './sereus/web-edge-platform';
import { DB_PREFIX, closeStores } from './sereus/strand-storage';

/** Bonum's app config for its strands: the schema in its strand form (core protocol/schema.ts). */
const BONUM_SAPP = { id: SAPP_ID, version: SAPP_VERSION, schema: appSchemaDDL(), signature: '' };
/** Node-local record of this party's books strand id. */
const booksKey = (partyId: string) => `bonum.books.${partyId}`;
/** How long a joining browser waits for the cadre to offer the party's books. */
const OFFER_WAIT_MS = 120_000;

export class NotSetUpError extends Error {
  constructor() {
    super('This browser is not set up for Sereus yet: start new books or join your cadre (Settings → Sereus).');
    this.name = 'NotSetUpError';
  }
}

export interface DeviceState {
  status: EdgeNodeStatus['state'] | 'not-set-up';
  peerId?: string;
  partyId?: string;
  owner: boolean;
  origin?: 'founded' | 'joined';
  booksStrandId?: string;
  relays: string[];
  error?: string;
}

class WebCadreService {
  private readonly edge = createWebEdgeNode();
  private books: StrandInstance | null = null;
  private opening: Promise<StrandInstance> | null = null;
  private readonly state = writable<DeviceState>({ status: 'stopped', owner: false, relays: [] });
  /** True only in the session that founded the books: the engine seeds the base catalog then, and never on a joiner. */
  foundedThisSession = false;
  private leaving = false;
  /** Each publish reads state asynchronously; only the latest may land, or an older "starting" overwrites "running". */
  private publishSeq = 0;

  constructor() {
    this.edge.onStatus(() => void this.publish());
  }

  /** The device's state, for the Sereus screen. */
  get device(): Readable<DeviceState> {
    return this.state;
  }

  /** Whether this browser has been set up (founded or joined a cadre). Also refreshes `device`. */
  async isSetUp(): Promise<boolean> {
    const setUp = !!(await this.edge.loadSavedStart());
    await this.publish();
    return setUp;
  }

  /** Start the node from the saved start. Throws NotSetUpError when there is none. */
  async ensureStarted(): Promise<CadreNode> {
    if (this.edge.node) return this.edge.node;
    const saved = await this.edge.loadSavedStart();
    if (!saved) {
      await this.publish();
      throw new NotSetUpError();
    }
    return this.edge.start(saved.options);
  }

  /** Found a new party with this browser as its owner, and new books in it. */
  async foundBooks(relayAddrs: string[] = []): Promise<void> {
    if (await this.isSetUp()) throw new Error('This browser is already set up.');
    const node = await this.edge.start({
      partyId: crypto.randomUUID(), bootstrapAddrs: [], relayAddrs, origin: 'founded', ownerKeyLabel: 'Bonum in a browser',
    });
    if (this.edge.status.state !== 'running' || this.edge.status.owner !== 'enrolled') {
      throw new Error('This browser could not become the owner of its new cadre.');
    }
    const strandId = crypto.randomUUID();
    const { instance, strandRow } = await node.foundStrand({
      strandId, type: 'c', memberPrivateKey: await generateStrandMemberKey(), sAppConfig: BONUM_SAPP,
    });
    if (!strandRow.MemberPrivateKey) throw new Error(`Books strand ${strandId} was founded without a membership key.`);
    await this.recordBooks(strandId);
    this.books = instance;
    this.foundedThisSession = true;
    log.data.info(`[Cadre] founded books ${strandId}`);
    await this.publish();
  }

  /** Join the user's cadre with a device invitation (pasted text). `onProgress` hears each attempt and pause. */
  async joinCadre(invitationText: string, signal?: AbortSignal, onProgress?: (p: EdgeJoinProgress) => void): Promise<void> {
    const invitation = decodeCadreInvitation(invitationText.trim());
    await this.edge.joinCadre(invitation, { signal, onProgress });
    log.data.info(`[Cadre] joined party ${invitation.partyId}`);
    await this.publish();
  }

  /** The books' database: start the node, find the party's books strand, attach it. */
  async openBooks(): Promise<Database> {
    if (!this.books) {
      this.opening ??= this.attachBooks().finally(() => { this.opening = null; });
      this.books = await this.opening;
    }
    return this.books.database!.getDatabase();
  }

  private async attachBooks(): Promise<StrandInstance> {
    const node = await this.ensureStarted();
    const strandId = (await this.recordedBooks()) ?? (await this.awaitOfferedBooks(node));
    // After a restart the control network re-offers the party's strands shortly after start: wait for this one.
    const deadline = Date.now() + OFFER_WAIT_MS;
    let row = node.getDiscoveredStrands().get(strandId);
    for (;;) {
      const running = node.getStrands().get(strandId);
      if (running?.database) return running;
      row = node.getDiscoveredStrands().get(strandId);
      if (row) break;
      if (Date.now() > deadline) throw new Error(`This party's books (${strandId}) were not offered by the cadre.`);
      await new Promise((r) => setTimeout(r, 250));
    }
    // A joined device: the founder's Header has to reach it before the strand is writable (attachStrandWhenWritable waits).
    const instance = await attachStrandWhenWritable(node, { strandRow: row, sAppConfig: BONUM_SAPP });
    log.data.info(`[Cadre] books attached: ${strandId}`);
    return instance;
  }

  /** A joined device learns the books strand from the control network's offer; it is recorded once seen. */
  private async awaitOfferedBooks(node: CadreNode): Promise<string> {
    const deadline = Date.now() + OFFER_WAIT_MS;
    for (;;) {
      const ids = [...new Set([...node.getStrands().keys(), ...node.getDiscoveredStrands().keys()])];
      if (ids.length > 1) throw new Error(`This party has ${ids.length} Bonum strands; choosing among them arrives with sharing.`);
      if (ids.length === 1) {
        await this.recordBooks(ids[0]);
        return ids[0];
      }
      if (Date.now() > deadline) throw new Error('No books arrived from your cadre yet: is one of your other devices online?');
      await new Promise((r) => setTimeout(r, 500));
    }
  }

  private async recordedBooks(): Promise<string | undefined> {
    const partyId = this.edge.options?.partyId;
    return partyId ? this.edge.nodeLocalRecords().get(booksKey(partyId)) : undefined;
  }

  private async recordBooks(strandId: string): Promise<void> {
    const records = this.edge.nodeLocalRecords();
    await records.set(booksKey(this.edge.options!.partyId), strandId);
    await records.flush();
  }

  machines(): Promise<CadreMachine[]> {
    return this.running().listMachines();
  }

  ownerKeys(): Promise<CadreOwnerKey[]> {
    return this.edge.listOwnerKeys();
  }

  /** This browser's owner key as text (optionally locked with a passphrase), for recovery or another device. */
  exportOwnerKey(passphrase?: string) {
    return this.edge.exportOwnerKey(passphrase ? { passphrase } : {});
  }

  /** Bring an owner key into this browser (exported from another device of the cadre). */
  async importOwnerKey(text: string, passphrase?: string) {
    const result = await this.edge.importOwnerKey(text.trim(), passphrase || undefined);
    await this.publish();
    return result;
  }

  /** A device invitation (owners only). */
  inviteDevice() {
    return this.running().createCadreInvitation();
  }

  /** Change the relays: the node is rebuilt with them. */
  async setRelays(relayAddrs: string[]): Promise<void> {
    const options = this.edge.options;
    if (!options) throw new NotSetUpError();
    this.books = null;
    await this.edge.restart({ ...options, relayAddrs });
    await this.publish();
  }

  private running(): CadreNode {
    const node = this.edge.node;
    if (!node) throw new Error('Sereus is not running on this browser.');
    return node;
  }

  private async publish(): Promise<void> {
    if (this.leaving) return; // reading the state reopens the databases a leave is deleting
    const seq = ++this.publishSeq;
    const options = this.edge.options ?? (await this.edge.loadSavedStart().catch(() => undefined))?.options;
    const peerId = await this.edge.identityPeerId().catch(() => undefined);
    const booksStrandId = options ? await this.recordedBooks().catch(() => undefined) : undefined;
    if (seq !== this.publishSeq) return; // a newer publish started meanwhile
    const status = this.edge.status; // read after the awaits: the status as it is now
    this.state.set({
      status: !options && status.state === 'stopped' ? 'not-set-up' : status.state,
      peerId,
      partyId: options?.partyId,
      owner: status.state === 'running' && status.owner === 'enrolled',
      origin: options?.origin,
      booksStrandId,
      relays: options?.relayAddrs ?? [],
      error: status.state === 'failed' ? String((status as { error?: unknown }).error ?? 'failed') : undefined,
    });
  }

  /**
   * Remove this browser's copy (Settings → Sereus → Leave this device): stop the node, then delete every database it
   * kept (identity, owner key, node-local records, control and strand blocks). The cadre and its other devices keep
   * everything; this browser starts over, not set up. Another open tab of this site blocks a delete.
   */
  async leaveThisDevice(): Promise<void> {
    this.leaving = true;
    this.books = null;
    await this.edge.stop().catch(() => undefined);
    await closeStores();
    const names = (await indexedDB.databases()).map((d) => d.name).filter((n): n is string => !!n?.startsWith(DB_PREFIX));
    for (const name of names) {
      // `blocked` also fires briefly for this page's own connections while they finish closing, so retry a few
      // times before concluding another tab holds the database.
      for (let attempt = 1; ; attempt++) {
        const outcome = await deleteDatabase(name);
        if (outcome === 'deleted') break;
        if (attempt === 6) throw new Error('Close the other tabs of this site first: they still hold this device open.');
        await closeStores();
        await new Promise((r) => setTimeout(r, 300 * attempt));
      }
    }
    log.data.info(`[Cadre] left this device: deleted ${names.length} databases`);
  }

  async stop(): Promise<void> {
    this.books = null;
    await this.edge.stop();
  }
}

/** Delete one IndexedDB database; `blocked` while a connection to it is still open. */
function deleteDatabase(name: string): Promise<'deleted' | 'blocked'> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.deleteDatabase(name);
    request.onsuccess = () => resolve('deleted');
    request.onerror = () => reject(request.error ?? new Error(`Deleting ${name} failed`));
    request.onblocked = () => resolve('blocked');
  });
}

export const webCadreService = new WebCadreService();
