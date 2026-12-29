// How well does local matching tell one resident from everyone else at this door? Runs on saved clips Ring has labelled.
//   npm -w recorder run face-eval -- <name>
// Only the named resident's faces are held for comparison, in memory. Everyone else is reduced to a score at once.
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ROOT, loadConfig, paths } from './config.ts';
import { MODELS, type ModelName, average, cosine, faceEngine } from './faces.ts';
import { frames } from './frames.ts';
import { Store, type EventDoc, type EventWithId } from './store.ts';

const name = process.argv[2];
if (!name) { console.error('usage: face-eval -- <name as Ring shows it>'); process.exit(1); }
const FPS = 2;
const models = Object.keys(MODELS) as ModelName[];
const engines = await Promise.all(models.map((m) => faceEngine(join(ROOT, '.models', 'faces'), m)));
if (engines.some((e) => !e)) { console.error('no face models'); process.exit(1); }
const cfg = loadConfig();
const store = new Store({ projectId: cfg.projectId, bucket: cfg.bucket, serviceAccountFile: paths.serviceAccount });
const saved = await store.db.collection('events').where('at', '>=', Date.now() - 30 * 86_400_000).get();
const events = saved.docs.map((d) => ({ ...(d.data() as EventDoc), id: d.id })).filter((e) => e.clip);
const mine = events.filter((e) => e.names?.length === 1 && e.names[0] === name);
const others = events.filter((e) => e.names?.length && !e.names.includes(name));
const unnamed = events.filter((e) => !e.names?.length);
const tmp = mkdtempSync(join(tmpdir(), 'porch-faces-'));
/** One face, seen through each model. */
interface Seen { v: Float32Array[]; size: number }
const ms = { detect: 0, embed: models.map(() => 0) };
let looked = 0, embedded = 0;
async function look(e: EventWithId): Promise<Seen[]> {
  const file = join(tmp, `${e.id}.mp4`), out: Seen[] = [];
  writeFileSync(file, await store.download(e.clip!));
  try {
    for await (const f of frames(file, { fps: FPS })) {
      const t = performance.now();
      const faces = (await engines[0]!.detect(f)).filter((q) => q.w >= 40);
      ms.detect += performance.now() - t; looked++;
      for (const face of faces) {
        const v: Float32Array[] = [];
        for (let m = 0; m < engines.length; m++) { const t = performance.now(); v.push(await engines[m]!.embed(f, face)); ms.embed[m] += performance.now() - t; }
        embedded++; out.push({ v, size: face.w });
      }
    }
  } finally { rmSync(file, { force: true, maxRetries: 10, retryDelay: 200 }); }
  return out;
}
const fix = (n: number) => n.toFixed(2);
async function pool<T, R>(xs: T[], n: number, f: (x: T) => Promise<R>): Promise<R[]> {
  const r: R[] = []; let k = 0;
  await Promise.all(Array.from({ length: n }, async () => { while (k < xs.length) { const j = k++; r[j] = await f(xs[j]); } }));
  return r;
}
try {
  const own = await pool(mine, 5, look);
  /** Scores a clip: each face against the person's average face, then the best three averaged (one lucky frame isn't a match). */
  const score = (seen: Seen[], known: Seen[], m: number) => {
    if (seen.length < 3) return null;
    const mean = average(known.filter((q) => q.size >= 80).map((q) => q.v[m]));
    return seen.map((q) => cosine(q.v[m], mean)).sort((x, y) => y - x).slice(0, 3).reduce((x, y) => x + y, 0) / 3;
  };
  const show = (xs: { id: string; s: (number | null)[] }[], m: number) => xs.filter((x) => x.s[m] != null).sort((x, y) => y.s[m]! - x.s[m]!).map((x) => fix(x.s[m]!)).join(' ');
  const self = mine.map((e, i) => ({ id: e.id, s: models.map((_, m) => score(own[i], own.filter((_, j) => j !== i).flat(), m)) }));
  const known = own.flat();
  const check = (list: EventWithId[]) => pool(list, 5, async (e) => { const seen = await look(e); return { id: e.id, s: models.map((_, m) => score(seen, known, m)) }; });
  const [rest, maybe] = [await check(others), await check(unnamed)];
  models.forEach((m, i) => {
    console.log(`${m}\n  ${name}, each clip against the others: ${show(self, i)}\n  someone else, by Ring's label:    ${show(rest, i)}\n  nobody named by Ring:             ${show(maybe, i)}`);
    console.log(`  highest other: ${[...rest].sort((x, y) => (y.s[i] ?? -1) - (x.s[i] ?? -1)).slice(0, 4).map((x) => `${x.id.slice(0, 15)}=${fix(x.s[i] ?? -1)}`).join(' ')}`);
    console.log(`  lowest own:    ${self.filter((x) => x.s[i] != null).sort((x, y) => x.s[i]! - y.s[i]!).slice(0, 4).map((x) => `${x.id.slice(0, 15)}=${fix(x.s[i]!)}`).join(' ')}`);
  });
  console.log(`too few faces to judge: ${self.filter((x) => x.s[0] == null).length} of ${mine.length} own, ${rest.filter((x) => x.s[0] == null).length} of ${others.length} other`);
  console.log(`${looked} frames; detect ${(ms.detect / looked).toFixed(0)} ms, ${models.map((m, i) => `${m} ${(ms.embed[i] / embedded).toFixed(0)} ms`).join(', ')} (5 clips at once)`);
} catch (e) { console.error(e); process.exitCode = 1; } finally { rmSync(tmp, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }); }
process.exit();
