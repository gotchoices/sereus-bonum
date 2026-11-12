import { describe, it, expect } from 'vitest';
import { SCHEMA_QSQL, splitStatements, appSchemaDDL } from './schema.js';

describe('schema', () => {
  // W8 (docs/quereus-workarounds.md): the splitter cuts on every `;` outside whole-line comments, so a `;` in a
  // trailing comment silently truncates a CREATE TABLE. Every statement must be a whole `create …`, and every
  // table must end with its closing parenthesis.
  it('splits into whole create statements', () => {
    const statements = splitStatements(SCHEMA_QSQL);
    expect(statements.length).toBeGreaterThan(10);
    for (const s of statements) {
      expect(s, s.slice(0, 80)).toMatch(/^create\s+(table|index|unique\s+index|view|materialized\s+view)\b/i);
      if (/^create\s+table/i.test(s)) expect(s.trimEnd(), s.slice(0, 80)).toMatch(/\)$/);
    }
  });

  it('has a strand form with no `create` prefixes', () => {
    expect(appSchemaDDL()).not.toMatch(/\bcreate\s+(table|index|unique|view|materialized)\b/i);
    expect(appSchemaDDL()).toMatch(/\btable entry\b/);
  });
});
