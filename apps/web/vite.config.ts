import { sveltekit } from '@sveltejs/kit/vite';
import { defineConfig, type Plugin } from 'vite';
import { fileURLToPath } from 'node:url';
import { readFileSync } from 'node:fs';

// @bonum/core is linked (`link:../../packages/core`), so the bundler resolves its imports from its real
// path, which would find a second copy of the stack before this app's. Pin exactly the core's
// peerDependencies to this app's copy, and nothing else (docs/app-family.md § Repository layout).
const corePeers = Object.keys(
  JSON.parse(readFileSync(new URL('../../packages/core/package.json', import.meta.url), 'utf8')).peerDependencies ?? {},
);

// Fail the build when a package that must be single-copy is bundled twice: two cadre-cores or two
// @libp2p/interface copies register transports and pass instanceof checks against the wrong one.
function singleStackCopy(names: string[]): Plugin {
  return {
    name: 'bonum-single-stack-copy',
    apply: 'build',
    generateBundle() {
      for (const name of names) {
        const roots = new Set<string>();
        for (const id of this.getModuleIds()) {
          const i = id.lastIndexOf(`/node_modules/${name}/`);
          if (i >= 0) roots.add(id.slice(0, i + `/node_modules/${name}`.length));
        }
        if (roots.size > 1) this.error(`${name} is bundled ${roots.size} times:\n  ${[...roots].join('\n  ')}`);
      }
    },
  };
}

// Empty stub for Node built-ins pulled in (transitively) by the Sereus p2p stack but never used on the
// browser path (also the target for a stray chai test-import in @optimystic/db-p2p).
const emptyModule = fileURLToPath(new URL('./src/lib/empty-module.js', import.meta.url));

// Browser bring-up for the quereus-p2p (Sereus/Optimystic/libp2p) backend, per the Sereus prescribed
// method — see @serfab/reference-app-web README §"Vite config notes" and src/polyfills.ts.
export default defineConfig({
  plugins: [sveltekit(), singleStackCopy(['@serfab/cadre-core', '@libp2p/interface', '@quereus/quereus'])],
  resolve: {
    // Force the BROWSER export condition so multiformats' hashes use crypto.subtle (not node:crypto).
    // See tmp/optimystic-review.md.
    conditions: ['browser', 'module', 'import', 'default'],
    alias: {
      // Node built-ins reached for by transitive libp2p deps. node:crypto / crypto are deliberately
      // NOT aliased — anything reaching for them in a browser bundle is a real bug to surface.
      'node:os': emptyModule,
      'node:net': emptyModule,
      'node:tls': emptyModule,
      os: emptyModule,
      net: emptyModule,
      tls: emptyModule,
      'node:stream': 'readable-stream',
      stream: 'readable-stream',
      'node:buffer': 'buffer',
      buffer: 'buffer',
      // stray test-only import in @optimystic/db-p2p (raw-storage-conformance → chai)
      chai: emptyModule,
    },
    dedupe: corePeers,
    // NOTE: the reference app also sets `dedupe: ['@multiformats/multiaddr']` (a gossipsub v12/v13
    // compat fix for multi-node *dialability*). It breaks bonum's build here ("Missing ./convert
    // specifier") because our transitive multiaddr layout differs, and single-node quereus-p2p doesn't
    // dial peers — so it's deferred until multi-node p2p is tackled (needs the multiaddr version pinned).
  },
  define: {
    global: 'globalThis',
  },
  optimizeDeps: {
    include: ['multiformats/hashes/sha2', 'buffer'],
  },
});
