import { defineConfig } from 'vitest/config';

// The decision logic and the tick are plain TypeScript with their I/O passed in, so they run in Node.
export default defineConfig({ test: { include: ['test/**/*.test.ts'] } });
