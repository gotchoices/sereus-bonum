// Bonum's wire contract: what every app must agree on to share books. One copy, here.
// See docs/app-family.md (packages/core → protocol).

import { SCHEMA_VERSION, appSchemaDDL } from './schema.js';

/** The sApp id every Bonum strand is published under (reverse-DNS; design/specs/project.md § Identity). */
export const SAPP_ID = 'org.sereus.bonum';

/** The sApp version carried in a strand's app config. */
export const SAPP_VERSION = '1.0';

export * from './schema.js';

/**
 * The app schema's version for Sereus (`SAppConfig.schemaVersion`, required since Sereus 1.24): raised with every change
 * to the schema, which is when SCHEMA_VERSION is raised. A strand refuses an app whose number is lower than the
 * newest one applied to it, so an old app can't strip what a newer one added.
 */
export const APP_SCHEMA_VERSION = SCHEMA_VERSION;

/**
 * Bonum's app config for its strands: every app attaches with this. Unsigned for now: the devices relax Sereus's
 * signature check (`requireSignedSchemas: false`) until signed schemas land (docs/STATUS.md § J6).
 */
export function bonumSAppConfig() {
  return { id: SAPP_ID, version: SAPP_VERSION, schema: appSchemaDDL(), schemaVersion: APP_SCHEMA_VERSION, signature: '' };
}
export * from './catalog.js';
