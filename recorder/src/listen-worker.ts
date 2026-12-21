// Runs in a worker thread: the models are synchronous native code, and a 60 s clip takes seconds, which must not stall
// live-view forwarding on the main thread.
import { parentPort, workerData } from 'node:worker_threads';
import sherpa from 'sherpa-onnx-node';
import { SOUNDS, heard, type Window } from './listen-rules.ts';

const dir: string = workerData.models;
const T = `${dir}/sherpa-onnx-ced-small-audio-tagging-2024-04-19`;
const A = `${dir}/sherpa-onnx-nemo-parakeet-unified-en-0.6b-int8-non-streaming`;
const tagger = new sherpa.AudioTagging({ model: { ced: `${T}/model.int8.onnx`, numThreads: 2, provider: 'cpu', debug: 0 }, labels: `${T}/class_labels_indices.csv` });
let asr: any = null;   // loaded on the first ring (600 MB)
const wanted = new Set(SOUNDS.flatMap((s) => s.labels));

parentPort!.on('message', ({ id, wav, transcribe }: { id: number; wav: string; transcribe: boolean }) => {
  try {
    const w = sherpa.readWave(wav);
    const sr = w.sampleRate, win = 3 * sr, hop = 1.5 * sr;
    const windows: Window[] = [];
    for (let i = 0; i < Math.max(1, w.samples.length - hop); i += hop) {
      const s = tagger.createStream();
      s.acceptWaveform({ sampleRate: sr, samples: w.samples.subarray(i, i + win) });
      const probs: Record<string, number> = {};
      for (const e of tagger.compute(s, 20) as { name: string; prob: number }[]) if (wanted.has(e.name)) probs[e.name] = e.prob;
      windows.push({ at: i / sr, probs });
    }
    const out = heard(windows);
    let transcript: string | null = null;
    if (transcribe && out.speech) {
      asr ??= new sherpa.OfflineRecognizer({ featConfig: { sampleRate: 16000, featureDim: 80 }, modelConfig: {
        transducer: { encoder: `${A}/encoder.int8.onnx`, decoder: `${A}/decoder.int8.onnx`, joiner: `${A}/joiner.int8.onnx` },
        tokens: `${A}/tokens.txt`, numThreads: 2, provider: 'cpu', debug: 0, modelType: 'nemo_transducer' } });
      const s = asr.createStream();
      s.acceptWaveform({ sampleRate: sr, samples: w.samples });
      asr.decode(s);
      transcript = (asr.getResult(s).text as string).trim() || null;
    }
    parentPort!.postMessage({ id, tags: out.tags, transcript });
  } catch (e) {
    parentPort!.postMessage({ id, error: (e as Error).message });
  }
});
