// The schema in the two forms the stores take. Source: schema/schema.qsql (one copy for every app).
import { SCHEMA_QSQL } from './schema.generated.js';

export { SCHEMA_QSQL };

/**
 * Bump when schema.qsql changes. A LOCAL store stamped with a different version is dropped and rebuilt from
 * the DDL (data discarded; re-import). A strand never discards data: its changes must be additive
 * (docs/app-family.md § The host). It is also the sApp's `schemaVersion` (protocol/index.ts): a strand refuses an
 * app whose version is below the newest one applied to it.
 */
export const SCHEMA_VERSION = 10;

/** Split DDL into statements: strip `--` comment lines, split on `;` (the DDL has no `;` inside literals). */
export function splitStatements(sql: string): string[] {
  return sql
    .split('\n').filter((l) => !l.trim().startsWith('--')).join('\n')
    .split(';').map((s) => s.trim()).filter((s) => s.length > 0);
}

/**
 * The schema as a strand's app schema. StrandDatabase wraps it in `declare schema App { ... }; apply schema App;`,
 * and a declared schema's items take no `create` prefix: `table`, `index`, `unique index`, `view`,
 * `materialized view`, `assertion`. Strip it from every item, not just tables: the parser keeps a
 * `create index` it doesn't model as an ignored placeholder, which older plugin-sereus applied as a
 * silent no-op (the strand ran with NO secondary indexes); ≥1.x refuses the schema instead.
 */
export function appSchemaDDL(sql: string = SCHEMA_QSQL): string {
  return sql
    .split('\n').filter((l) => !l.trim().startsWith('--')).join('\n')
    .replace(/\bcreate\s+(?=(?:unique\s+)?index\b|table\b|(?:materialized\s+)?view\b|assertion\b)/gi, '')
    .trim();
}
