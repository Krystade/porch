import { syncBuiltinESMExports } from 'node:module';
import os from 'node:os';
import { expect, test } from 'vitest';
import { RTCPeerConnection } from 'werift';
import { oneCard, pickCard, usedAddress } from '../src/one-card.ts';

const ip = (address: string, netmask = '255.255.255.0') => ({ address, netmask, family: 'IPv4', mac: '', internal: false, cidr: null }) as os.NetworkInterfaceInfo;
const v6 = { address: 'fe80::1', netmask: '', family: 'IPv6', mac: '', internal: false, cidr: null, scopeid: 1 } as os.NetworkInterfaceInfo;
const cards = { 'Wi-Fi': [v6, ip('10.0.0.8')], 'Wi-Fi 2': [v6, ip('10.0.0.9')], WSL: [ip('172.19.160.1', '255.255.240.0')] };
test('a second card on the same network is left out, other networks stay', () => {
  expect(Object.keys(oneCard(cards, '10.0.0.8'))).toEqual(['Wi-Fi', 'WSL']);
  expect(Object.keys(oneCard(cards, '10.0.0.9'))).toEqual(['Wi-Fi 2', 'WSL']);
});
test('when it is unknown which one is used, all stay', () => {
  expect(oneCard(cards, null)).toBe(cards);
  expect(oneCard(cards, '10.9.9.9')).toBe(cards);
});
test('the video library sees the picked cards', async () => {
  const before = os.networkInterfaces;
  try {
    await pickCard();
    expect(os.networkInterfaces).not.toBe(before);
    os.networkInterfaces = () => ({ lo: [ip('127.0.0.1')] });
    syncBuiltinESMExports();
    const pc = new RTCPeerConnection({ iceServers: [] });
    pc.addTransceiver('video', { direction: 'recvonly' });
    await pc.setLocalDescription(await pc.createOffer());
    const sdp = pc.localDescription!.sdp;
    await pc.close();
    expect([...sdp.matchAll(/^a=candidate:\S+ \d udp \d+ (\S+) \d+ typ host/gim)].map((m) => m[1])).toEqual(['127.0.0.1']);
  } finally { os.networkInterfaces = before; syncBuiltinESMExports(); }
  expect(await usedAddress('127.0.0.1')).toBe('127.0.0.1');
});
