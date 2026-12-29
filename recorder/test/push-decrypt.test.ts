import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { expect, it } from 'vitest';

// vitest loads modules differently from tsx, so this has to run in a real tsx process. http_ece 1.2.2+ is ESM-only and
// comes up empty there: every Ring push arrived and was lost (package.json overrides pins 1.2.1).
it('Ring pushes can be decrypted under tsx, which is how the recorder runs', () => {
  const tsx = createRequire(import.meta.url).resolve('tsx/cli');
  const out = execFileSync(process.execPath, [tsx, fileURLToPath(new URL('./fixtures/push-decrypt.ts', import.meta.url))], { encoding: 'utf8' });
  expect(JSON.parse(out)).toEqual({ data: { hello: 'porch' } });
}, 30_000);
