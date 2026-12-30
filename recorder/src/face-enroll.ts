// Learns one resident's face from this door's own clips, for the door unlock. Run by, or with, that resident.
//   npm -w recorder run face-enroll -- <name> [<phone ip> <phone mac>] learn, and save the pictures used for them to check
//   npm -w recorder run face-enroll -- <name> confirm                  they checked: every picture is them
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ROOT, SECRETS, loadConfig, paths } from './config.ts';
import { TEMPLATE, average, cosine, faceEngine, similarity, warp } from './faces.ts';
import { ffmpegPath } from './ffmpeg.ts';
import { frames } from './frames.ts';
import { loadResidents, saveResident } from './residents.ts';
import { Store, type EventDoc } from './store.ts';

const [name, ip = '', mac = ''] = process.argv.slice(2);
if (ip === 'confirm') {
  const r = loadResidents().find((x) => x.name === name);
  if (!r) { console.error(`${name} isn't enrolled yet`); process.exit(1); }
  if (!r.phone.mac) { console.error(`${name} has no phone yet, so the door can't use them`); process.exit(1); }
  saveResident({ ...r, confirmed: true });
  console.log(`${name} confirmed`);
  process.exit(0);
}
if (!name || !ip !== !mac) { console.error('usage: face-enroll -- <name> [<phone ip> <phone mac>] | <name> confirm'); process.exit(1); }
const engine = await faceEngine(join(ROOT, '.models', 'faces'));
if (!engine) { console.error('no face models'); process.exit(1); }
const cfg = loadConfig();
const store = new Store({ projectId: cfg.projectId, bucket: cfg.bucket, serviceAccountFile: paths.serviceAccount });
const saved = await store.db.collection('events').where('at', '>=', Date.now() - 30 * 86_400_000).get();
const clips = saved.docs.map((d) => ({ ...(d.data() as EventDoc), id: d.id })).filter((e) => e.clip && e.names?.length === 1 && e.names[0] === name);
const tmp = mkdtempSync(join(tmpdir(), 'porch-enroll-'));
const TILE = 224;
interface Pic { v: Float32Array; pic: Uint8Array; clip: string; score: number }
try {
  const queue = [...clips], pics: Pic[] = [];
  await Promise.all(Array.from({ length: 5 }, async () => {
    for (let e = queue.shift(); e; e = queue.shift()) {
      const file = join(tmp, `${e.id}.mp4`);
      writeFileSync(file, await store.download(e.clip!));
      for await (const f of frames(file, { fps: 2 })) for (const face of await engine.detect(f)) {
        if (face.w < 80) continue;
        const k = TILE / 112;
        pics.push({ v: await engine.embed(f, face), clip: e.id, score: 0, pic: warp(f, similarity(face.marks, TEMPLATE.map(([x, y]) => [(x * 0.7 + 17) * k, (y * 0.7 + 17) * k])), TILE) });
      }
    }
  }));
  // Someone else can walk through a clip labelled with one name, and turned-away faces only add noise: keep what agrees.
  let keep = pics;
  for (let i = 0; i < 5; i++) { const mean = average(keep.map((p) => p.v)); pics.forEach((p) => { p.score = cosine(p.v, mean); }); keep = pics.filter((p) => p.score >= 0.5); }
  if (keep.length < 20) throw new Error(`only ${keep.length} usable pictures`);
  saveResident({ name, phone: { ip, mac }, face: [...average(keep.map((p) => p.v))], confirmed: false });
  const by = new Map<string, Pic[]>();
  for (const p of keep) by.set(p.clip, [...(by.get(p.clip) ?? []), p]);
  console.log(`${clips.length} clips, ${pics.length} faces, ${keep.length} kept from ${by.size} clips: ${[...by].map(([, v]) => v.length).join(' ')}`);
  // The least certain pictures of each clip: a wrong one would be among them.
  const show = [...by.values()].flatMap((v) => { const s = v.sort((a, b) => a.score - b.score); return s.length > 2 ? [s[0], s[1], s[s.length - 1]] : s; });
  const cols = 6, rows = Math.ceil(show.length / cols), sheet = Buffer.alloc(cols * TILE * rows * TILE * 3, 255);
  show.forEach((p, i) => { for (let y = 0; y < TILE; y++) sheet.set(p.pic.subarray(y * TILE * 3, (y + 1) * TILE * 3), ((Math.floor(i / cols) * TILE + y) * cols * TILE + (i % cols) * TILE) * 3); });
  const jpg = join(SECRETS, `faces-${name}.jpg`);
  const r = spawnSync(ffmpegPath(), ['-hide_banner', '-loglevel', 'error', '-y', '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-s', `${cols * TILE}x${rows * TILE}`, '-i', '-', '-q:v', '3', jpg], { input: sheet, windowsHide: true });
  if (r.status !== 0) throw new Error(`picture sheet failed: ${r.stderr}`);
  console.log(jpg);
} catch (e) { console.error(e); process.exitCode = 1; } finally { rmSync(tmp, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }); }
process.exit();
