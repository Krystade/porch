import { describe, expect, it } from 'vitest';
import { ArrivalTracker, joinsNear, leadSeconds, parseDhcpRequest, visitStarts } from '../src/phone-arrival.ts';

describe('ArrivalTracker', () => {
  it('is an arrival only when it joins after a long silence, never on the first contact', () => {
    const t = new ArrivalTracker(120_000);
    expect(t.heard(1000, true)).toBeNull();
    expect(t.heard(100_000, true)).toBeNull();
    expect(t.heard(220_001, true)).toEqual({ awayMs: 120_001 });
    expect(t.heard(220_500, true)).toBeNull();   // it asks more than once: still one arrival
  });
  it('a phone that only dozed at home has not arrived, even if it renews its address later', () => {
    const t = new ArrivalTracker(120_000);
    t.heard(0, false);
    expect(t.heard(156_000, false)).toBeNull();
    expect(t.heard(190_000, true)).toBeNull();
  });
  it('still counts when another sign of the phone beats the join request', () => {
    const t = new ArrivalTracker(120_000);
    t.heard(0, false);
    expect(t.heard(300_000, false)).toBeNull();
    expect(t.heard(302_000, true)).toEqual({ awayMs: 300_000 });
  });
});

describe('parseDhcpRequest', () => {
  const packet = (options: number[]) => {
    const b = Buffer.alloc(240);
    b[0] = 1; b[1] = 1; b[2] = 6;
    Buffer.from('020000000001', 'hex').copy(b, 28);
    b.writeUInt32BE(0x63825363, 236);
    return Buffer.concat([b, Buffer.from(options)]);
  };
  it('reads who is asking and for which address', () => {
    expect(parseDhcpRequest(packet([53, 1, 3, 0, 50, 4, 192, 0, 2, 7, 255]))).toEqual({ mac: '020000000001', ip: '192.0.2.7' });
  });
  it('survives a cut-off option and ignores replies and junk', () => {
    expect(parseDhcpRequest(packet([50, 4, 192]))).toEqual({ mac: '020000000001', ip: null });
    const reply = packet([255]); reply[0] = 2;
    expect(parseDhcpRequest(reply)).toBeNull();
    expect(parseDhcpRequest(Buffer.from('hi'))).toBeNull();
  });
});

it('measures an arrival against the nearest visit, by when the motion started', () => {
  const visits = visitStarts('2026-01-02T03:04:12.000Z motion on Door: event 20260102-030405500-1 via push, 7 s after it started\nclip 20260102-030405500-1 saved\n');
  expect(visits).toEqual([Date.UTC(2026, 0, 2, 3, 4, 5, 500)]);
  expect(leadSeconds(visits[0] - 20_000, visits)).toBe(20);
  expect(leadSeconds(visits[0] + 3_000, visits)).toBe(-3);
  expect(leadSeconds(visits[0] - 600_000, visits)).toBeNull();
});

it("counts each device once per visit, only for joins around it", () => {
  const m = 60_000, visits = [100 * m, 200 * m];
  const joins = [{ mac: 'a', at: 98 * m }, { mac: 'a', at: 99 * m }, { mac: 'a', at: 201 * m }, { mac: 'b', at: 96 * m }, { mac: 'c', at: 150 * m }];
  expect(joinsNear(visits, joins)).toEqual([{ mac: 'a', visits: 2 }, { mac: 'b', visits: 1 }]);
});
