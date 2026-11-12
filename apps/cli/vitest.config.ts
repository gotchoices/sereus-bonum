import { defineConfig } from 'vitest/config';

// The CLI test spawns the built `bonum` (dist/bonum.js) and syncs a real (small) book: allow it time.
export default defineConfig({ test: { include: ['src/**/*.test.ts'], testTimeout: 60000, hookTimeout: 60000 } });
