import { expect, test } from 'vitest';
import { RingCameraSource } from '../src/ring.ts';

const still = (ageMin: number | undefined, uuid?: string) => new RingCameraSource({
  id: 1, name: 'x', getSnapshot: async () => Buffer.from('jpg'), lastSnapshotTimestampLocal: ageMin === undefined ? undefined : Date.now() - ageMin * 60_000,
} as never).snapshot(uuid ? { snapshotUuid: uuid } as never : undefined).then((b) => b?.toString() ?? null);
test("a stored still isn't passed off as the door now", async () => {
  expect([await still(0), await still(9), await still(11), await still(undefined)]).toEqual(['jpg', 'jpg', null, 'jpg']);
});
test("a visit's own still may be older", async () => { expect(await still(60, 'u1')).toBe('jpg'); });
