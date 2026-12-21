import { describe, expect, it } from 'vitest';
import { STILL_DEFAULT_MS, stillMs } from './testflags';

describe('test-only URL switches', () => {
  it('a production build ignores ?still= (a crafted link cannot end live view early)', () => {
    expect(stillMs(false, '?still=1')).toBe(STILL_DEFAULT_MS);
    expect(stillMs(false, '?still=x')).toBe(STILL_DEFAULT_MS);
  });
  it('dev builds honour a positive ?still=, and junk falls back instead of firing at once', () => {
    expect(stillMs(true, '?still=1500')).toBe(1500);
    expect(stillMs(true, '?still=x')).toBe(STILL_DEFAULT_MS);
    expect(stillMs(true, '?still=0')).toBe(STILL_DEFAULT_MS);
    expect(stillMs(true, '')).toBe(STILL_DEFAULT_MS);
  });
});
