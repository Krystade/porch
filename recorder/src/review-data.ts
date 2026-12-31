// What clip-review draws besides the video: sound by pitch, and the door's log beside it. Pure, so it is unit-tested.

const SIZE = 512, STEP_HZ = 50;
/** Edges of the bands in Hz, low to high. */
export const EDGES = Array.from({ length: 33 }, (_, i) => 80 * 2 ** (i * Math.log2(7800 / 80) / 32));

/** In-place FFT; `re.length` is a power of two. */
function fft(re: Float64Array, im: Float64Array) {
  const n = re.length;
  for (let i = 1, j = 0; i < n; i++) {
    let b = n >> 1;
    for (; j & b; b >>= 1) j ^= b;
    j ^= b;
    if (i < j) { [re[i], re[j]] = [re[j], re[i]]; [im[i], im[j]] = [im[j], im[i]]; }
  }
  for (let len = 2; len <= n; len <<= 1) {
    const a = -2 * Math.PI / len;
    for (let i = 0; i < n; i += len) for (let k = 0; k < len / 2; k++) {
      const c = Math.cos(a * k), s = Math.sin(a * k), p = i + k, q = p + len / 2;
      const x = re[q] * c - im[q] * s, y = re[q] * s + im[q] * c;
      re[q] = re[p] - x; im[q] = im[p] - y; re[p] += x; im[p] += y;
    }
  }
}

/** 50 rows a second, each with the loudness of 32 bands as 0 (silent, -100 dB) to 100. */
export function bands(pcm: Float32Array, rate: number): number[][] {
  const out: number[][] = [], step = rate / STEP_HZ;
  for (let at = 0; at + SIZE <= pcm.length; at += step) {
    const re = new Float64Array(SIZE), im = new Float64Array(SIZE);
    for (let i = 0; i < SIZE; i++) re[i] = pcm[at + i] * (0.5 - 0.5 * Math.cos(2 * Math.PI * i / SIZE));
    fft(re, im);
    out.push(EDGES.slice(0, -1).map((lo, b) => {
      const from = Math.max(1, Math.floor(lo * SIZE / rate)), to = Math.max(from + 1, Math.floor(EDGES[b + 1] * SIZE / rate));
      let sum = 0;
      for (let k = from; k < to; k++) sum += (re[k] ** 2 + im[k] ** 2) / (SIZE / 4) ** 2;
      return Math.round(Math.min(100, Math.max(0, 100 + 10 * Math.log10(sum / (to - from) + 1e-12))));
    }));
  }
  return out;
}

const SAY: [RegExp, string][] = [
  [/: ARRIVED via/, 'phone joined Wi-Fi'], [/ first picture after/, 'live video up'], [/ first face after/, 'live: first face'],
  [/ UNLOCKING /, 'unlock sent'], [/ UNLOCKED for/, 'lock says unlocked'], [/ door: open/, 'door seen open'],
  [/ nobody in view for/, 'lock sent'], [/ LOCKED AGAIN/, 'lock says locked'],
];
/** The door log's steps around one clip, in seconds after the time in the clip's id. */
export function doorMarks(log: string, id: string): { t: number; label: string }[] {
  const m = id.match(/^(\d{4})(\d\d)(\d\d)-(\d\d)(\d\d)(\d\d)(\d{3})/);
  if (!m) return [];
  const [y, mo, d, h, mi, s, ms] = m.slice(1).map(Number), start = Date.UTC(y, mo - 1, d, h, mi, s, ms);
  return log.split(/\r?\n/).flatMap((l) => {
    const t = (Date.parse(l.slice(0, 24)) - start) / 1000, label = SAY.find(([re]) => re.test(l))?.[1];
    return label && t > -30 && t < 90 ? [{ t: +t.toFixed(2), label }] : [];
  });
}
