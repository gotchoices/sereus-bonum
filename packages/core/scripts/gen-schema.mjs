// Turn schema/schema.qsql into src/protocol/schema.generated.ts (a string the core can import on every
// platform; tsc has no `?raw`). Writes only when the text changed, so an unchanged build stays a no-op.
import { readFileSync, writeFileSync, existsSync } from 'node:fs';

const qsql = readFileSync(new URL('../schema/schema.qsql', import.meta.url), 'utf8');
const out = new URL('../src/protocol/schema.generated.ts', import.meta.url);
const ts = `// GENERATED from schema/schema.qsql by scripts/gen-schema.mjs — edit the .qsql, not this file.
/** Bonum's executable schema: plain Quereus DDL (\`create table …;\`, \`create index …;\`). */
export const SCHEMA_QSQL = ${JSON.stringify(qsql)};
`;
if (!existsSync(out) || readFileSync(out, 'utf8') !== ts) writeFileSync(out, ts);
