import { describe, expect, it } from 'vitest';
import { afterPress, HOLD_MS } from './talk';

describe('Talk button', () => {
  it('a tap turns talk on, a second tap turns it off', () => {
    expect(afterPress(false, 120)).toBe('on');
    expect(afterPress(true, 120)).toBe('off');
  });
  it('holding talks only while held', () => {
    expect(afterPress(false, HOLD_MS)).toBe('off');
    expect(afterPress(false, 3000)).toBe('off');
  });
});
