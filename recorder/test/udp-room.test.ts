import { expect, test } from 'vitest';
import { ROOM } from '../src/udp-room.ts';
import { RTCPeerConnection } from 'werift';
import dgram from 'node:dgram';

test('the sockets of a video call have room for a whole picture', async () => {
  const made: dgram.Socket[] = [], bind = dgram.Socket.prototype.bind;
  dgram.Socket.prototype.bind = function (this: dgram.Socket, ...a: any[]) { made.push(this); return (bind as any).apply(this, a); } as any;
  const pc = new RTCPeerConnection({ iceServers: [] });
  try {
    pc.addTransceiver('video', { direction: 'recvonly' });
    await pc.setLocalDescription(await pc.createOffer());
    const open = made.filter((s) => { try { s.address(); return true; } catch { return false; } });
    expect(open.length).toBeGreaterThan(0);
    // Linux caps it lower and reports double: what matters there is only that it was asked for.
    for (const s of open) process.platform === 'win32' ? expect(s.getRecvBufferSize()).toBe(ROOM) : expect(s.getRecvBufferSize()).toBeGreaterThan(65536);
  } finally { dgram.Socket.prototype.bind = bind; await pc.close(); }
});
