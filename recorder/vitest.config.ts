// Needs the emulators: run from the repo root with `npm run test:recorder`.
import { defineConfig } from 'vitest/config';
export default defineConfig({ test: { environment: 'node', include: ['test/**/*.test.ts'], testTimeout: 60_000, hookTimeout: 30_000, fileParallelism: false } });
