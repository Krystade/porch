// Shows a clip being gone through, live, in a page on this PC: the video follows along with a box on every face, and a
// timeline fills in with match scores, sound and what the door did. Only this PC can open it; nothing is uploaded or
// saved, and the page is always silent.
//   npm -w recorder run clip-review -- <event id> [<event id> ...]     then open http://localhost:8791
import { createServer, type ServerResponse } from 'node:http';
import { spawn } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { ROOT, loadConfig, paths } from './config.ts';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { faceEngine } from './faces.ts';
import { ffmpegPath } from './ffmpeg.ts';
import { frames } from './frames.ts';
import { bands, doorMarks } from './review-data.ts';
import { MATCH, DoorDecision, loadResidents } from './residents.ts';
import { Store } from './store.ts';

const PORT = 8791, FPS = 8, RATE = 16_000;
const ids = process.argv.slice(2);
if (!ids.length) { console.error('Give one or more event ids.'); process.exit(1); }
const cfg = loadConfig();
const store = new Store({ projectId: cfg.projectId, bucket: cfg.bucket, serviceAccountFile: paths.serviceAccount });
const clips = new Map<string, Buffer>();
const past: string[] = [], open = new Set<ServerResponse>();
/** Everything said so far is kept, so a page opened late catches up. */
function say(e: object) { const s = `data: ${JSON.stringify(e)}\n\n`; past.push(s); open.forEach((r) => r.write(s)); }

createServer((q, r) => {
  // Another site's page must not be able to read this one by pointing a name at this PC.
  if (!/^(localhost|127\.0\.0\.1):\d+$/.test(q.headers.host ?? '')) { r.writeHead(403).end(); return; }
  if (q.url === '/events') {
    r.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-store' });
    past.forEach((s) => r.write(s)); open.add(r); q.on('close', () => open.delete(r)); return;
  }
  const clip = clips.get(q.url?.match(/^\/clip\/([\w-]+)$/)?.[1] ?? '');
  if (clip) { r.writeHead(200, { 'content-type': 'video/mp4', 'cache-control': 'no-store' }).end(clip); return; }
  if (q.url === '/') { r.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' }).end(readFileSync(join(ROOT, 'src', 'clip-review.html'))); return; }
  r.writeHead(404).end();
}).listen(PORT, '127.0.0.1', () => console.log(`http://localhost:${PORT}`));

const engine = await faceEngine(join(ROOT, '.models', 'faces'));
if (!engine) throw new Error('no face models');
const dir = mkdtempSync(join(tmpdir(), 'porch-review-'));
process.on('exit', () => rmSync(dir, { recursive: true, force: true }));

/** Loudness per band, 50 times a second. */
async function sound(id: string, file: string) {
  const p = spawn(ffmpegPath(), ['-hide_banner', '-loglevel', 'error', '-i', file, '-vn', '-ac', '1', '-ar', String(RATE), '-f', 'f32le', '-'], { windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] });
  const got: Buffer[] = [];
  for await (const b of p.stdout) got.push(b as Buffer);
  const all = Buffer.concat(got), pcm = new Float32Array(all.buffer.slice(all.byteOffset, all.byteOffset + (all.length >> 2) * 4));
  const rows = bands(pcm, RATE);
  for (let i = 0; i < rows.length; i += 50) say({ kind: 'sound', id, from: i / 50, rows: rows.slice(i, i + 50) });
}

for (const id of ids) {
  const clip = await store.download(`events/${id}/clip.mp4`).catch(() => null);
  if (!clip) { console.log(`${id}: no clip`); continue; }
  clips.set(id, clip);
  const file = join(dir, `${id}.mp4`); writeFileSync(file, clip);
  const marks = existsSync(paths.doorLog) ? doorMarks(readFileSync(paths.doorLog, 'utf8'), id) : [];
  say({ kind: 'clip', id, need: MATCH, marks });
  const heard = sound(id, file), door = new DoorDecision(loadResidents());
  const began = Date.now(); let i = 0;
  for await (const f of frames(file, { fps: FPS })) {
    const t = i++ / FPS, faces = [];
    for (const q of await engine.detect(f)) {
      const { score } = door.face(await engine.embed(f, q), t * 1000);
      faces.push({ x: q.x / f.width, y: q.y / f.height, w: q.w / f.width, h: q.h / f.height, px: Math.round(q.w), score: +score.toFixed(2) });
      console.log(`${t.toFixed(2)} ${Math.round(q.w)} px, match ${score.toFixed(2)}`);
    }
    say({ kind: 'frame', id, t, faces });
  }
  await heard;
  say({ kind: 'done', id, seconds: i / FPS });
  console.log(`${id}: ${(i / FPS).toFixed(0)} s of video in ${((Date.now() - began) / 1000).toFixed(0)} s`);
}
