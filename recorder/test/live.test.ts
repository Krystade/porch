// Live view pieces that need no emulator or network: the H.264 format the answer declares, keyframe throttling,
// TURN credential minting (fake fetch), the PC's ICE servers, and the one-line phone diagnostics summary.
import { describe, expect, it } from 'vitest';
import { h264Formats, liveLogLine, throttle } from '../src/live.ts';
import { mintIce, pcIceServers, STUN, TURN_TTL_S } from '../src/turn.ts';

const video = (lines: string[]) => `v=0\r\nm=audio 9 UDP/TLS/RTP/SAVPF 111\r\na=rtpmap:111 opus/48000/2\r\nm=video 9 UDP/TLS/RTP/SAVPF 96 98 100\r\n${lines.join('\r\n')}\r\n`;
// Synthetic offers shaped like Safari's (Constrained High first) and Chrome's (Baseline first, High later).
const safari = video(['a=rtpmap:96 H264/90000', 'a=fmtp:96 level-asymmetry-allowed=1;packetization-mode=1;profile-level-id=640c1f',
  'a=rtpmap:98 H264/90000', 'a=fmtp:98 level-asymmetry-allowed=1;packetization-mode=1;profile-level-id=42e01f']);
const chrome = video(['a=rtpmap:96 H264/90000', 'a=fmtp:96 level-asymmetry-allowed=1;packetization-mode=1;profile-level-id=42e01f',
  'a=rtpmap:98 H264/90000', 'a=fmtp:98 level-asymmetry-allowed=1;packetization-mode=0;profile-level-id=64001f',
  'a=rtpmap:100 H264/90000', 'a=fmtp:100 level-asymmetry-allowed=1;packetization-mode=1;profile-level-id=64001f']);
const baselineOnly = video(['a=rtpmap:96 H264/90000', 'a=fmtp:96 level-asymmetry-allowed=1;packetization-mode=1;profile-level-id=42e01f']);

describe('H.264 format in the answer (Ring sends High profile)', () => {
  it('declares the High payload type the phone offered, ahead of Baseline', () => {
    expect(h264Formats(safari)[0]).toContain('profile-level-id=640c1f');
    expect(h264Formats(chrome)[0]).toBe('level-asymmetry-allowed=1;packetization-mode=1;profile-level-id=64001f');
  });
  it('falls back to Constrained Baseline only when the phone offers no High', () => {
    expect(h264Formats(baselineOnly)).toEqual(['level-asymmetry-allowed=1;packetization-mode=1;profile-level-id=42e01f']);
  });
});

describe('keyframe requests to Ring', () => {
  it('passes the first through and drops repeats within the gap', () => {
    let t = 0, n = 0;
    const k = throttle(() => n++, 1000, () => t);
    k(); k(); t = 999; k(); t = 1000; k();
    expect(n).toBe(2);
  });
});

describe('TURN', () => {
  const reply = { iceServers: [{ urls: ['stun:stun.cloudflare.com:3478'] },
    { urls: ['turn:turn.cloudflare.com:3478?transport=udp', 'turns:turn.cloudflare.com:443?transport=tcp'], username: 'u', credential: 'c' }] };
  it('mints with the key, asks for the TTL, and stamps the expiry', async () => {
    let seen: any;
    const r = await mintIce({ keyId: 'k', apiToken: 't' }, async (url, init) => { seen = { url, init }; return { ok: true, status: 201, json: async () => reply }; }, 1000);
    expect(seen.url).toBe('https://rtc.live.cloudflare.com/v1/turn/keys/k/credentials/generate-ice-servers');
    expect(seen.init.headers.Authorization).toBe('Bearer t');
    expect(JSON.parse(seen.init.body)).toEqual({ ttl: TURN_TTL_S });
    expect(r).toEqual({ iceServers: reply.iceServers, expires: 1000 + TURN_TTL_S * 1000 });
  });
  it('a failed mint throws instead of writing STUN-only "credentials"', async () => {
    await expect(mintIce({ keyId: 'k', apiToken: 't' }, async () => ({ ok: false, status: 401, json: async () => ({}) }))).rejects.toThrow('401');
  });
  it('the PC uses STUN plus one UDP relay, and STUN alone when the credentials are missing or about to expire', () => {
    const now = 1e9;
    expect(pcIceServers({ ...reply, expires: now + 3600_000 }, now)).toEqual([...STUN, { urls: ['turn:turn.cloudflare.com:3478?transport=udp'], username: 'u', credential: 'c' }]);
    expect(pcIceServers({ ...reply, expires: now + 10 * 60_000 }, now)).toEqual(STUN);
    expect(pcIceServers(null, now)).toEqual(STUN);
  });
});

describe('phone diagnostics line', () => {
  it('names the result, phase times and candidate types', () => {
    const l = liveLogLine('x', { live: 'L1', result: 'error', reason: 'answer-timeout', error: "The home PC didn't answer.", ms: 28100,
      phases: { written: 400 }, local: { host: 2, srflx: 1 }, turn: true });
    expect(l).toBe(`livelog L1: error (answer-timeout) "The home PC didn't answer." after 28.1s · written 0.4s answer - connected - frame - · phone host2 srflx1 relay0 · pc - · pair - · turn`);
  });
});
