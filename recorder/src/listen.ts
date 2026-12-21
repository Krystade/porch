// Hears a saved clip: sound labels for every visit, and a transcript for rings. All on this PC; audio never leaves it.
import { Worker } from 'node:worker_threads';
import { existsSync, rmSync } from 'node:fs';
import { runFfmpeg } from './ffmpeg.ts';

export interface Heard { tags: string[]; transcript: string | null }
export type Listen = (clip: string, transcribe: boolean) => Promise<Heard>;

export function listener(modelsDir: string, log: (m: string) => void): Listen | null {
  if (!existsSync(`${modelsDir}/sherpa-onnx-ced-small-audio-tagging-2024-04-19`)) { log('listening off: no sound models in ' + modelsDir); return null; }
  let worker: Worker | null = null, seq = 0;
  const waiting = new Map<number, (r: any) => void>();
  const start = () => {
    worker = new Worker(new URL('./listen-worker.ts', import.meta.url), { workerData: { models: modelsDir } });
    worker.on('message', (m) => { waiting.get(m.id)?.(m); waiting.delete(m.id); });
    worker.on('error', (e: Error) => { log(`listener crashed: ${e.message}`); for (const r of waiting.values()) r({ error: e.message }); waiting.clear(); worker = null; });
  };
  return async (clip, transcribe) => {
    const wav = clip.replace(/\.mp4$/, '') + '.16k.wav';
    await runFfmpeg(['-i', clip, '-vn', '-ac', '1', '-ar', '16000', wav]);
    try {
      if (!worker) start();
      const id = ++seq;
      const r = await new Promise<any>((res) => { waiting.set(id, res); worker!.postMessage({ id, wav, transcribe }); });
      if (r.error) throw new Error(r.error);
      return { tags: r.tags, transcript: r.transcript };
    } finally { rmSync(wav, { force: true }); }
  };
}
