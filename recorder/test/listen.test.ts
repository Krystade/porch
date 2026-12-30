// Real models on synthetic/CC0 fixtures: knock.wav is "Knock on door.wav" (Wikimedia Commons, CC0); speech.wav is
// Windows' built-in voice. Skipped when the models aren't downloaded (see README).
import { existsSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { listener } from '../src/listen.ts';
import { runFfmpeg } from '../src/ffmpeg.ts';
import { heard } from '../src/listen-rules.ts';

const MODELS = join(import.meta.dirname, '..', '.models');
const has = existsSync(MODELS);
const dir = mkdtempSync(join(tmpdir(), 'porch-listen-'));
// The fixture inside a 20 s clip of hallway-like hiss, as an mp4 like a real clip.
async function clip(name: string, fixture: string | null) {
  const out = join(dir, `${name}.mp4`);
  const noise = ['-f', 'lavfi', '-i', 'anoisesrc=d=20:c=pink:a=0.02:r=16000'];
  if (!fixture) await runFfmpeg([...noise, '-c:a', 'aac', out]);
  else await runFfmpeg([...noise, '-i', fixture, '-filter_complex', '[1]adelay=6000[f];[0][f]amix=inputs=2:normalize=0', '-c:a', 'aac', out]);
  return out;
}

describe.skipIf(!has)('listening to clips (real models)', () => {
  const listen = has ? listener(MODELS, () => {})! : null!;
  it('hears a knock in hallway noise, and nothing in plain noise', async () => {
    expect((await listen(await clip('knock', 'test/fixtures/knock.wav'), false)).tags).toContain('knock');
    expect(await listen(await clip('quiet', null), true)).toEqual({ tags: [], transcript: null });
  }, 60_000);
  it('transcribes speech only when asked (rings), and labels voices either way', async () => {
    const c = await clip('talk', 'test/fixtures/speech.wav');
    const ring = await listen(c, true);
    expect(ring.tags).toContain('voices');
    expect(ring.transcript?.toLowerCase()).toMatch(/package for apartment (12|twelve)/);
    expect((await listen(c, false)).transcript).toBeNull();
  }, 120_000);
});

describe('sound rules', () => {
  it('a label needs one window at its threshold; speech for a transcript needs less than the voices label', () => {
    expect(heard([{ at: 0, probs: { Knock: 0.29 } }, { at: 1.5, probs: { Knock: 0.31 } }]).tags).toEqual(['knock']);
    expect(heard([{ at: 0, probs: { Knock: 0.29, Bark: 0.1 } }]).tags).toEqual([]);
    expect(heard([{ at: 0, probs: { Speech: 0.2 } }])).toEqual({ tags: [], speech: true });
  });
});
