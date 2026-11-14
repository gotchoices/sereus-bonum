// Adapted from Sereus reference-app-web (sereus/packages/reference-app-web/src/lib, MIT, 2026-11-03). Generic browser
// platform glue for cadre-core's edge node, which Sereus ships packaged for React Native (@serfab/cadre-rn) but not for the
// web; see docs/sereus-findings.md S10. Keep in step with upstream when it changes.
/**
 * web-edge-platform.ts — the browser tab's `EdgeNodePlatform`: `@serfab/cadre-core/edge-node`'s
 * `createEdgeNode` over IndexedDB. The key store and the node-local store are
 * `node-local-slots.ts`'s, over the node-local database; raw block storage is one database per
 * storage scope, opened on first use (`strand-storage.ts`); the transports are the browser's.
 * Everything else (the transitions, owner genesis, the saved start, joining another cadre,
 * dissolving the one left, acting on a removal) is the edge node's. The browser counterpart of
 * `@serfab/cadre-rn/phone-node`.
 */
import {
	createEdgeNode,
	lazyRawStorage,
	type EdgeNode,
	type EdgeNodeStorage,
	type NodeLocalKv,
} from '@serfab/cadre-core/edge-node';
import type { IRawStorage, Libp2pTransports } from '@optimystic/db-p2p';
import { supportsStrictDurability } from '@optimystic/db-p2p-storage-web';
import { webSockets } from '@libp2p/websockets';
import { circuitRelayTransport } from '@libp2p/circuit-relay-v2';
import { closeStores, deleteStore, NODE_LOCAL_STORE_KEY, openHandle, openJournal, openStore } from './strand-storage.js';
import { nodeLocalKeyStore, nodeLocalKv } from './node-local-slots.js';

/** `EdgeNodeStorage.id`: one tab, one node. Two tabs are two processes, each with an edge node of this id. */
export const WEB_STORAGE_ID = 'bonum-web';

/** Create the tab's edge node. Called once, at module load of `cadre-web.ts`. */
export function createWebEdgeNode(): EdgeNode {
	const openNodeLocal = (): ReturnType<typeof openHandle> => openHandle(NODE_LOCAL_STORE_KEY);
	return createEdgeNode({
		keyStore: nodeLocalKeyStore(openNodeLocal),
		storage: webEdgeStorage(nodeLocalKv(openNodeLocal)),
		transports,
		listenAddrs,
		// libp2p's browser default denies dialing plain-WebSocket, private and loopback
		// addresses, which blocks this dev/reference surface from dialing a local or unsecured
		// peer: an out-of-band invitation pointing at a `127.0.0.1/.../ws` responder, or the
		// strand-cohort dial in the formation → convergence e2e (see README).
		allowPrivateDial: true,
		// Bonum's schema is not signed yet (its sApp id is reverse-DNS, not an author key), so relax cadre-core's
		// fail-closed signature check, as the `bonum` CLI does. To be replaced by a signed schema: docs/STATUS.md § J6.
		configure: (config) => ({ ...config, requireSignedSchemas: false }),
	});
}

/**
 * The tab's storage: a database per scope, holding a strand's offline journal beside its blocks,
 * and the node-local store beside them. No `trustedOwnerSlot`:
 * the anchor is the node-local record cadre-core files under `trusted-owners.<partyId>`, the key
 * tabs used before the edge node.
 */
function webEdgeStorage(nodeLocal: NodeLocalKv): EdgeNodeStorage {
	// What `IndexedDBRawStorage` reports once opened, stated here because the proxy is read before any open.
	const durability = supportsStrictDurability() ? 'power-loss' : 'process-crash';
	return {
		id: WEB_STORAGE_ID,
		rawStorage: (scope): IRawStorage => lazyRawStorage(() => openStore(scope), durability),
		offlineJournal: (scope) => openJournal(scope),
		destroyScope: (scope) => deleteStore(scope),
		nodeLocal: () => nodeLocal,
		close: () => closeStores(),
	};
}

/**
 * WebSocket + circuit relay: no TCP in a tab. (The reference app adds WebRTC so a relayed connection can upgrade to a
 * direct one; Bonum adds it when it needs browser-to-browser links. Until then the tab dials its always-on device.)
 */
function transports(_relayAddrs: readonly string[]): Libp2pTransports {
	return [webSockets(), circuitRelayTransport()];
}

/** A tab can accept no connection of its own; with a relay, cadre-core adds the bare `/p2p-circuit` entry itself. */
function listenAddrs(_relayAddrs: readonly string[]): string[] {
	return [];
}
