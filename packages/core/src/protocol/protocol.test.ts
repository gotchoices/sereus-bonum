import { describe, expect, it } from 'vitest';
import { SAPP_ID, SAPP_VERSION } from './index.js';

describe('protocol', () => {
  // These are persisted contracts: every installed device's strands are published under this id, so a
  // change orphans them. Change them only together with a migration.
  it('keeps the published sApp identity', () => {
    expect(SAPP_ID).toBe('org.sereus.bonum');
    expect(SAPP_VERSION).toBe('1.0');
  });
});
