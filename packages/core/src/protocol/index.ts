// Bonum's wire contract: what every app must agree on to share books. One copy, here.
// See docs/app-family.md (packages/core → protocol).

/** The sApp id every Bonum strand is published under (reverse-DNS; design/specs/project.md § Identity). */
export const SAPP_ID = 'org.sereus.bonum';

/** The sApp version carried in a strand's app config. */
export const SAPP_VERSION = '1.0';

export * from './schema.js';
export * from './catalog.js';
