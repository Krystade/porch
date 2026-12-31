import { describe, expect, it } from 'vitest';
import { type Packet, Reorder, Unpack, settings } from '../src/live-video.ts';

const pkt = (n: number, payload: number[] = [1], marker = false): Packet => ({ header: { sequenceNumber: n & 0xffff, marker }, payload: Buffer.from(payload) });
const seqs = (ps: Packet[]) => ps.map((p) => p.header.sequenceNumber);

describe('Reorder', () => {
  it('passes packets straight through, and holds the ones after a gap until it is filled', () => {
    const r = new Reorder(250);
    expect(seqs(r.push(pkt(5), 0))).toEqual([5]);
    expect(seqs(r.push(pkt(7), 10))).toEqual([]);
    expect(seqs(r.push(pkt(8), 20))).toEqual([]);
    expect(seqs(r.push(pkt(6), 100))).toEqual([6, 7, 8]);
    expect([r.lost, r.recovered]).toEqual([0, 1]);
  });
  it('gives up on a gap after the wait, counting what is lost, and ignores it when it comes later', () => {
    const r = new Reorder(250);
    r.push(pkt(1), 0); r.push(pkt(4), 10);
    expect(r.take(259)).toEqual([]);
    expect(seqs(r.take(260))).toEqual([4]);
    expect(r.lost).toBe(2);
    expect(r.push(pkt(2), 270)).toEqual([]);
    expect(seqs(r.push(pkt(5), 280))).toEqual([5]);
  });
  it('carries on where the numbers wrap, and drops copies', () => {
    const r = new Reorder(250);
    expect(seqs([65534, 0, 65535, 65535, 1].flatMap((n) => r.push(pkt(n), 0)))).toEqual([65534, 65535, 0, 1]);
  });
});

describe('Unpack', () => {
  const S = [0, 0, 0, 1], E = [0, 0, 0, 1, 9, 0xf0];
  it('unpacks single, bundled and split pieces, and marks the end of a picture', () => {
    const u = new Unpack();
    expect([...u.push(pkt(1, [0x65, 7, 8], true))]).toEqual([...S, 0x65, 7, 8, ...E]);
    expect([...u.push(pkt(2, [24, 0, 2, 0x67, 1, 0, 1, 0x68]))]).toEqual([...S, 0x67, 1, ...S, 0x68]);
    expect([...u.push(pkt(3, [0x7c, 0x85, 1]))]).toEqual([]);
    expect([...u.push(pkt(4, [0x7c, 0x05, 2]))]).toEqual([]);
    expect([...u.push(pkt(5, [0x7c, 0x45, 3], true))]).toEqual([...S, 0x65, 1, 2, 3, ...E]);
  });
  it('leaves out a split piece with a hole in it, and recovers with the next', () => {
    const u = new Unpack();
    u.push(pkt(3, [0x7c, 0x85, 1]));
    expect([...u.push(pkt(5, [0x7c, 0x45, 3]))]).toEqual([]);
    expect([...u.push(pkt(6, [0x61, 4]))]).toEqual([...S, 0x61, 4]);
  });
});
it('reads the settings from the answer when they are there', () => {
  expect([...settings('a=fmtp:96 packetization-mode=1;sprop-parameter-sets=Z0I=,aM4=;x=1\r\n')]).toEqual([0, 0, 0, 1, 0x67, 0x42, 0, 0, 0, 1, 0x68, 0xce]);
  expect(settings('nothing').length).toBe(0);
});
