/** Talk button: a tap turns talking on or off; holding it talks only while held (walkie-talkie). */
export const HOLD_MS = 400;
export function afterPress(wasTalking: boolean, heldMs: number): 'on' | 'off' {
  if (wasTalking) return 'off';
  return heldMs >= HOLD_MS ? 'off' : 'on';
}

